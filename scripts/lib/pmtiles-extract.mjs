// Extract a bounding box from a remote PMTiles v3 archive into a local file.
// Pure Node (no external binaries). Reads the remote archive with HTTP range
// requests, so only the tiles inside the box are downloaded. Resumable.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { bytesToHeader, zxyToTileId } from 'pmtiles';

const HEADER_LEN = 127;
const ROOT_MAX = 16384 - HEADER_LEN;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- HTTP ----------
export async function fetchRange(url, offset, length, tries = 6) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
      if (res.status !== 206) throw new Error(`HTTP ${res.status} for range request`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length !== length) throw new Error(`short read ${buf.length}/${length}`);
      return buf;
    } catch (err) {
      if (attempt >= tries) throw err;
      await sleep(Math.min(30000, 1000 * 2 ** attempt));
    }
  }
}

function limiter(n) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= n || !queue.length) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    fn().then(resolve, reject).finally(() => { active--; next(); });
  };
  return (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); next(); });
}

// ---------- PMTiles directory encoding ----------
function decompress(buf, compression) {
  if (compression === 1 || compression === 0) return buf; // none / unknown
  if (compression === 2) return zlib.gunzipSync(buf);
  throw new Error(`Unsupported internal compression ${compression}`);
}

function readVarint(buf, state) {
  let val = 0, mult = 1, b;
  do {
    b = buf[state.pos++];
    val += (b & 0x7f) * mult;
    mult *= 128;
  } while (b & 0x80);
  return val;
}

export function deserializeDirectory(buf) {
  const st = { pos: 0 };
  const n = readVarint(buf, st);
  const entries = new Array(n);
  let lastId = 0;
  for (let i = 0; i < n; i++) {
    lastId += readVarint(buf, st);
    entries[i] = { tileId: lastId, offset: 0, length: 0, runLength: 1 };
  }
  for (let i = 0; i < n; i++) entries[i].runLength = readVarint(buf, st);
  for (let i = 0; i < n; i++) entries[i].length = readVarint(buf, st);
  for (let i = 0; i < n; i++) {
    const v = readVarint(buf, st);
    entries[i].offset = v === 0 && i > 0 ? entries[i - 1].offset + entries[i - 1].length : v - 1;
  }
  return entries;
}

class ByteWriter {
  constructor(size = 1 << 16) { this.buf = Buffer.alloc(size); this.pos = 0; }
  byte(b) {
    if (this.pos >= this.buf.length) {
      const nb = Buffer.alloc(this.buf.length * 2);
      this.buf.copy(nb);
      this.buf = nb;
    }
    this.buf[this.pos++] = b;
  }
  varint(v) {
    while (v >= 0x80) { this.byte((v % 128) | 0x80); v = Math.floor(v / 128); }
    this.byte(v);
  }
  done() { return this.buf.subarray(0, this.pos); }
}

export function serializeDirectory(entries) {
  const w = new ByteWriter();
  w.varint(entries.length);
  let lastId = 0;
  for (const e of entries) { w.varint(e.tileId - lastId); lastId = e.tileId; }
  for (const e of entries) w.varint(e.runLength);
  for (const e of entries) w.varint(e.length);
  entries.forEach((e, i) => {
    const prev = entries[i - 1];
    if (i > 0 && e.offset === prev.offset + prev.length) w.varint(0);
    else w.varint(e.offset + 1);
  });
  return zlib.gzipSync(w.done());
}

function buildDirectories(entries) {
  const root = serializeDirectory(entries);
  if (root.length <= ROOT_MAX) return { root, leaves: Buffer.alloc(0) };
  for (let leafSize = 4096; ; leafSize *= 2) {
    const rootEntries = [];
    const leafBufs = [];
    let off = 0;
    for (let i = 0; i < entries.length; i += leafSize) {
      const slice = entries.slice(i, i + leafSize);
      const b = serializeDirectory(slice);
      rootEntries.push({ tileId: slice[0].tileId, offset: off, length: b.length, runLength: 0 });
      leafBufs.push(b);
      off += b.length;
    }
    const r = serializeDirectory(rootEntries);
    if (r.length <= ROOT_MAX) return { root: r, leaves: Buffer.concat(leafBufs) };
  }
}

function serializeHeader(h) {
  const b = Buffer.alloc(HEADER_LEN);
  b.write('PMTiles', 0, 'ascii');
  b.writeUInt8(3, 7);
  const u64 = (v, o) => b.writeBigUInt64LE(BigInt(v), o);
  u64(h.rootDirectoryOffset, 8);
  u64(h.rootDirectoryLength, 16);
  u64(h.jsonMetadataOffset, 24);
  u64(h.jsonMetadataLength, 32);
  u64(h.leafDirectoryOffset, 40);
  u64(h.leafDirectoryLength, 48);
  u64(h.tileDataOffset, 56);
  u64(h.tileDataLength, 64);
  u64(h.numAddressedTiles, 72);
  u64(h.numTileEntries, 80);
  u64(h.numTileContents, 88);
  b.writeUInt8(h.clustered ? 1 : 0, 96);
  b.writeUInt8(h.internalCompression, 97);
  b.writeUInt8(h.tileCompression, 98);
  b.writeUInt8(h.tileType, 99);
  b.writeUInt8(h.minZoom, 100);
  b.writeUInt8(h.maxZoom, 101);
  const e7 = (v, o) => b.writeInt32LE(Math.round(v * 1e7), o);
  e7(h.minLon, 102); e7(h.minLat, 106); e7(h.maxLon, 110); e7(h.maxLat, 114);
  b.writeUInt8(h.centerZoom, 118);
  e7(h.centerLon, 119); e7(h.centerLat, 123);
  return b;
}

// ---------- geometry ----------
const lonToX = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z);
function latToY(lat, z) {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
}

function wantedTileIds([w, s, e, n], minZoom, maxZoom) {
  const ids = [];
  for (let z = minZoom; z <= maxZoom; z++) {
    const max = 2 ** z - 1;
    const x0 = Math.max(0, lonToX(w, z)), x1 = Math.min(max, lonToX(e, z));
    const y0 = Math.max(0, latToY(n, z)), y1 = Math.min(max, latToY(s, z));
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) ids.push(zxyToTileId(z, x, y));
  }
  return Float64Array.from(ids).sort();
}

function lowerBound(arr, v) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (arr[mid] < v) lo = mid + 1; else hi = mid; }
  return lo;
}

const fmtBytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${(n / 1e3).toFixed(0)} KB`);

// ---------- main ----------
export async function extract({ url, out, bbox, minZoom = 0, maxZoom = 15, concurrency = 8, dryRun = false, log = console.log }) {
  const first = await fetchRange(url, 0, 16384);
  const header = bytesToHeader(first.buffer.slice(first.byteOffset, first.byteOffset + first.length));
  if (header.specVersion !== 3) throw new Error(`Unsupported PMTiles version ${header.specVersion}`);
  maxZoom = Math.min(maxZoom, header.maxZoom);
  minZoom = Math.max(minZoom, header.minZoom);

  const wanted = wantedTileIds(bbox, minZoom, maxZoom);
  log(`Tiles in area (z${minZoom}-${maxZoom}): ${wanted.length.toLocaleString()}`);
  const anyWanted = (lo, hi) => { const k = lowerBound(wanted, lo); return k < wanted.length && wanted[k] < hi; };

  const limit = limiter(concurrency);
  let dirsFetched = 0;
  const loadDir = async (offset, length) => {
    const raw = await limit(() => fetchRange(url, offset, length));
    dirsFetched++;
    return deserializeDirectory(decompress(raw, header.internalCompression));
  };

  // Resolve directories into a flat, tileId-ordered list of wanted tile runs (source offsets).
  const resolve = async (entries) => {
    const parts = entries.map((e, i) => {
      if (e.runLength === 0) {
        const hi = i + 1 < entries.length ? entries[i + 1].tileId : Infinity;
        if (!anyWanted(e.tileId, hi)) return [];
        return loadDir(header.leafDirectoryOffset + e.offset, e.length).then(resolve);
      }
      const res = [];
      const end = e.tileId + e.runLength;
      let k = lowerBound(wanted, e.tileId);
      while (k < wanted.length && wanted[k] < end) {
        const start = wanted[k];
        let r = 1;
        k++;
        while (k < wanted.length && wanted[k] === start + r && wanted[k] < end) { r++; k++; }
        res.push({ tileId: start, offset: e.offset, length: e.length, runLength: r });
      }
      return res;
    });
    const resolved = await Promise.all(parts);
    return resolved.flat();
  };

  log('Reading tile index…');
  const rootRaw = first.subarray(header.rootDirectoryOffset, header.rootDirectoryOffset + header.rootDirectoryLength);
  const srcEntries = await resolve(deserializeDirectory(decompress(rootRaw, header.internalCompression)));
  log(`Index read (${dirsFetched} directory blocks). ${srcEntries.length.toLocaleString()} tile entries.`);

  // Unique tile contents, ordered by source offset (keeps clustering).
  const uniq = new Map();
  for (const e of srcEntries) if (!uniq.has(e.offset)) uniq.set(e.offset, e.length);
  const srcOffsets = Float64Array.from(uniq.keys()).sort();
  const newOffset = new Map();
  let tileDataLength = 0;
  for (const off of srcOffsets) { newOffset.set(off, tileDataLength); tileDataLength += uniq.get(off); }

  // Output entries (merge consecutive ids that share the same content).
  const outEntries = [];
  let addressed = 0;
  for (const e of srcEntries) {
    const o = newOffset.get(e.offset);
    addressed += e.runLength;
    const last = outEntries[outEntries.length - 1];
    if (last && last.offset === o && last.tileId + last.runLength === e.tileId) last.runLength += e.runLength;
    else outEntries.push({ tileId: e.tileId, offset: o, length: e.length, runLength: e.runLength });
  }

  // Download plan: merge nearby byte ranges into chunks.
  const GAP = 128 * 1024, MAX_CHUNK = 16 * 1024 * 1024;
  const chunks = [];
  let cur = null;
  for (const off of srcOffsets) {
    const len = uniq.get(off);
    if (cur && off - (cur.start + cur.len) <= GAP && off + len - cur.start <= MAX_CHUNK) {
      cur.len = off + len - cur.start;
      cur.tiles.push(off);
    } else {
      cur = { start: off, len, tiles: [off] };
      chunks.push(cur);
    }
  }
  const downloadBytes = chunks.reduce((a, c) => a + c.len, 0);
  log(`Map data: ${fmtBytes(tileDataLength)} (download ≈ ${fmtBytes(downloadBytes)} in ${chunks.length.toLocaleString()} requests)`);
  if (dryRun) return { tileDataLength, downloadBytes };

  // Metadata + directories + header.
  const metaRaw = await fetchRange(url, header.jsonMetadataOffset, header.jsonMetadataLength);
  const meta = JSON.parse(decompress(metaRaw, header.internalCompression).toString('utf8'));
  meta.extract = { source: url, bbox, minZoom, maxZoom, created: new Date().toISOString() };
  const metaBuf = zlib.gzipSync(Buffer.from(JSON.stringify(meta)));
  const { root, leaves } = buildDirectories(outEntries);
  const h = {
    rootDirectoryOffset: HEADER_LEN,
    rootDirectoryLength: root.length,
    jsonMetadataOffset: HEADER_LEN + root.length,
    jsonMetadataLength: metaBuf.length,
    leafDirectoryOffset: HEADER_LEN + root.length + metaBuf.length,
    leafDirectoryLength: leaves.length,
    tileDataOffset: HEADER_LEN + root.length + metaBuf.length + leaves.length,
    tileDataLength,
    numAddressedTiles: addressed,
    numTileEntries: outEntries.length,
    numTileContents: srcOffsets.length,
    clustered: header.clustered,
    internalCompression: 2,
    tileCompression: header.tileCompression,
    tileType: header.tileType,
    minZoom, maxZoom,
    minLon: bbox[0], minLat: bbox[1], maxLon: bbox[2], maxLat: bbox[3],
    centerZoom: Math.min(6, maxZoom),
    centerLon: (bbox[0] + bbox[2]) / 2,
    centerLat: (bbox[1] + bbox[3]) / 2,
  };

  // Resume support.
  const partial = `${out}.partial`;
  const progressFile = `${out}.progress.json`;
  const planKey = JSON.stringify({ url, bbox, minZoom, maxZoom, chunks: chunks.length, tileDataLength });
  let done = new Set();
  if (fs.existsSync(partial) && fs.existsSync(progressFile)) {
    try {
      const p = JSON.parse(fs.readFileSync(progressFile, 'utf8'));
      if (p.planKey === planKey) done = new Set(p.done);
    } catch { /* start fresh */ }
  }
  if (!done.size) { fs.rmSync(partial, { force: true }); }
  const fh = await fs.promises.open(partial, done.size ? 'r+' : 'w');
  await fh.write(Buffer.concat([serializeHeader(h), root, metaBuf, leaves]), 0, h.tileDataOffset, 0);
  if (done.size) log(`Resuming: ${done.size}/${chunks.length} chunks already downloaded.`);

  let bytesDone = chunks.reduce((a, c, i) => a + (done.has(i) ? c.len : 0), 0);
  const startBytes = bytesDone;
  const t0 = Date.now();
  let lastSave = 0, lastLog = 0;
  const saveProgress = (force) => {
    if (!force && Date.now() - lastSave < 3000) return;
    lastSave = Date.now();
    fs.writeFileSync(progressFile, JSON.stringify({ planKey, done: [...done] }));
  };
  const report = (force) => {
    if (!force && Date.now() - lastLog < 2000) return;
    lastLog = Date.now();
    const secs = (Date.now() - t0) / 1000;
    const rate = (bytesDone - startBytes) / Math.max(secs, 0.001);
    const eta = rate > 0 ? (downloadBytes - bytesDone) / rate : 0;
    const pct = ((bytesDone / downloadBytes) * 100).toFixed(1);
    log(`  ${pct}%  ${fmtBytes(bytesDone)} / ${fmtBytes(downloadBytes)}  ${fmtBytes(rate)}/s  ETA ${Math.ceil(eta / 60)} min`);
  };

  await Promise.all(chunks.map((c, i) => done.has(i) ? null : limit(async () => {
    const buf = await fetchRange(url, header.tileDataOffset + c.start, c.len);
    const pieces = c.tiles.map((off) => buf.subarray(off - c.start, off - c.start + uniq.get(off)));
    const outBuf = Buffer.concat(pieces);
    await fh.write(outBuf, 0, outBuf.length, h.tileDataOffset + newOffset.get(c.tiles[0]));
    done.add(i);
    bytesDone += c.len;
    saveProgress(false);
    report(false);
  })));
  report(true);
  await fh.close();
  fs.renameSync(partial, out);
  fs.rmSync(progressFile, { force: true });
  log(`Wrote ${out} (${fmtBytes(fs.statSync(out).size)})`);
  return { tileDataLength, downloadBytes };
}
