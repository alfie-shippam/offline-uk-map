// Build the resource index (water, medical, food, fuel, shelter, tools) from the
// points of interest already inside the offline map. Needs no internet.
import fs from 'node:fs';
import os from 'node:os';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { bytesToHeader, tileIdToZxy } from 'pmtiles';
import { deserializeDirectory } from './pmtiles-extract.mjs';
import { CATEGORIES } from '../../public/resources.js';

const KIND_CAT = new Map(CATEGORIES.flatMap((c) => Object.keys(c.kinds).map((k) => [k, c.id])));

function readAt(fd, offset, length) {
  const b = Buffer.alloc(length);
  if (fs.readSync(fd, b, 0, length, offset) !== length) throw new Error('Map file is shorter than its index says');
  return b;
}

// ---------- vector tile reading (protobuf), only what is needed here ----------
class Pb {
  constructor(buf) { this.b = buf; this.p = 0; }
  get more() { return this.p < this.b.length; }
  varint() {
    let v = 0, mult = 1, x;
    do { x = this.b[this.p++]; v += (x & 127) * mult; mult *= 128; } while (x & 128);
    return v;
  }
  /** Next field as [number, value]; value is a number or a byte range. */
  field() {
    const tag = this.varint(), type = tag & 7, n = Math.floor(tag / 8);
    if (type === 0) return [n, this.varint()];
    if (type === 2) { const len = this.varint(); this.p += len; return [n, this.b.subarray(this.p - len, this.p)]; }
    this.p += type === 1 ? 8 : 4;
    return [n, null];
  }
}
const zigzag = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);

function readPois(tile, z, x, y, emit) {
  const t = new Pb(tile);
  while (t.more) {
    const [f, layer] = t.field();
    if (f !== 3) continue;
    const features = [], keys = [], vals = [];
    let name = '', extent = 4096;
    for (const l = new Pb(layer); l.more;) {
      const [k, v] = l.field();
      if (k === 1) { name = v.toString(); if (name !== 'pois') break; }
      else if (k === 2) features.push(v);
      else if (k === 3) keys.push(v.toString());
      else if (k === 4) { const val = new Pb(v), [vt, raw] = val.field(); vals.push(vt === 1 ? raw.toString() : null); }
      else if (k === 5) extent = v;
    }
    if (name !== 'pois') continue;
    for (const feat of features) {
      let tags = null, geom = null;
      for (const q = new Pb(feat); q.more;) { const [k, v] = q.field(); if (k === 2) tags = v; else if (k === 4) geom = v; }
      if (!tags || !geom) continue;
      const props = {};
      for (const q = new Pb(tags); q.more;) { const k = keys[q.varint()]; props[k] = vals[q.varint()]; }
      const cat = KIND_CAT.get(props.kind);
      if (!cat) continue;
      const q = new Pb(geom);
      q.varint(); // "move to" command
      const px = zigzag(q.varint()), py = zigzag(q.varint());
      if (px < 0 || py < 0 || px >= extent || py >= extent) continue; // belongs to the neighbouring tile
      const n = 2 ** z;
      const lon = ((x + px / extent) / n) * 360 - 180;
      const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / extent)) / n))) * 180) / Math.PI;
      emit([cat, props.kind, props['name:en'] || props.name || '', lat, lon]);
    }
  }
}

// ---------- worker: read a share of the tiles ----------
if (!isMainThread && workerData?.resourceTiles) {
  const { mapFile, ids, offsets, lengths, compressed } = workerData.resourceTiles;
  const fd = fs.openSync(mapFile, 'r');
  const rows = [];
  for (let i = 0; i < ids.length;) {
    // Neighbouring tiles are stored together, so read them in blocks.
    const start = offsets[i];
    let j = i, end = start;
    while (j < ids.length && offsets[j] + lengths[j] - start <= 4 << 20 && offsets[j] - end < 1 << 16) { end = Math.max(end, offsets[j] + lengths[j]); j++; }
    if (j === i) { end = start + lengths[i]; j++; }
    const block = readAt(fd, start, end - start);
    for (; i < j; i++) {
      const raw = block.subarray(offsets[i] - start, offsets[i] - start + lengths[i]);
      readPois(compressed ? zlib.gunzipSync(raw) : raw, ...tileIdToZxy(ids[i]), (r) => rows.push(r));
    }
  }
  fs.closeSync(fd);
  parentPort.postMessage(rows);
}

// ---------- main ----------
export async function buildResources({ mapFile, out, log = console.log }) {
  const t0 = Date.now();
  const fd = fs.openSync(mapFile, 'r');
  const first = readAt(fd, 0, 127);
  const h = bytesToHeader(first.buffer.slice(first.byteOffset, first.byteOffset + 127));
  if (h.tileCompression > 2) throw new Error(`Unsupported tile compression ${h.tileCompression}`);
  const dir = (offset, length) => {
    const raw = readAt(fd, offset, length);
    return deserializeDirectory(h.internalCompression === 2 ? zlib.gunzipSync(raw) : raw);
  };
  // Every point of interest is in the most detailed zoom level. Runs of identical tiles are empty sea or land.
  const tiles = [];
  const walk = (entries) => {
    for (const e of entries) {
      if (e.runLength === 0) walk(dir(h.leafDirectoryOffset + e.offset, e.length));
      else if (e.runLength === 1 && tileIdToZxy(e.tileId)[0] === h.maxZoom) tiles.push(e);
    }
  };
  walk(dir(h.rootDirectoryOffset, h.rootDirectoryLength));
  fs.closeSync(fd);
  tiles.sort((a, b) => a.offset - b.offset);
  log(`  reading ${tiles.length.toLocaleString()} map tiles…`);

  const n = Math.max(1, Math.min(6, Math.floor(os.availableParallelism() / 2)));
  const share = Math.ceil(tiles.length / n);
  const results = await Promise.all(Array.from({ length: n }, (_, i) => new Promise((resolve, reject) => {
    const part = tiles.slice(i * share, (i + 1) * share);
    const w = new Worker(new URL(import.meta.url), { workerData: { resourceTiles: {
      mapFile, compressed: h.tileCompression === 2,
      ids: Float64Array.from(part, (e) => e.tileId),
      offsets: Float64Array.from(part, (e) => h.tileDataOffset + e.offset),
      lengths: Float64Array.from(part, (e) => e.length),
    } } });
    w.once('message', resolve);
    w.once('error', reject);
    w.once('exit', (code) => reject(new Error(`Map reader stopped early (code ${code})`))); // no effect once resolved
  })));

  const tmp = `${out}.tmp`;
  fs.rmSync(tmp, { force: true });
  const db = new DatabaseSync(tmp);
  db.exec(`
    PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;
    CREATE TABLE resources (id INTEGER PRIMARY KEY, cat TEXT, kind TEXT, name TEXT, lat REAL, lon REAL);
    BEGIN;`);
  const ins = db.prepare('INSERT INTO resources (cat, kind, name, lat, lon) VALUES (?,?,?,?,?)');
  const counts = {};
  for (const rows of results) for (const r of rows) { ins.run(...r); counts[r[0]] = (counts[r[0]] || 0) + 1; }
  db.exec('COMMIT; CREATE INDEX resources_cat_lat ON resources (cat, lat, lon);');
  db.close();
  fs.renameSync(tmp, out);
  for (const c of CATEGORIES) log(`  ${c.label}: ${(counts[c.id] || 0).toLocaleString()}`);
  log(`Wrote ${out} (${(fs.statSync(out).size / 1e6).toFixed(0)} MB, ${((Date.now() - t0) / 1000).toFixed(0)}s)`);
}
