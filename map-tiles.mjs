// Reading features straight out of the offline map's vector tiles.
import fs from 'node:fs';
import { PMTiles } from 'pmtiles';

/** Minimal protobuf reader. */
export class Pb {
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
export const zigzag = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);
const text = (b) => Buffer.from(b.buffer, b.byteOffset, b.length).toString();

/**
 * Calls emit({ layer, props, type, extent, parts }) for the wanted layers. Only text properties are
 * read. type: 1 point, 2 line, 3 area. parts() decodes the shape: lists of [x, y] in tile units.
 */
export function readFeatures(tile, layers, emit) {
  for (const t = new Pb(tile); t.more;) {
    const [f, body] = t.field();
    if (f !== 3) continue;
    const features = [], keys = [], vals = [];
    let layer = '', extent = 4096;
    for (const l = new Pb(body); l.more;) {
      const [k, v] = l.field();
      if (k === 1) { layer = text(v); if (!layers.has(layer)) break; }
      else if (k === 2) features.push(v);
      else if (k === 3) keys.push(text(v));
      else if (k === 4) { const [vt, raw] = new Pb(v).field(); vals.push(vt === 1 ? text(raw) : null); }
      else if (k === 5) extent = v;
    }
    if (!layers.has(layer)) continue;
    for (const feat of features) {
      let tags = null, geom = null, type = 0;
      for (const q = new Pb(feat); q.more;) { const [k, v] = q.field(); if (k === 2) tags = v; else if (k === 3) type = v; else if (k === 4) geom = v; }
      if (!tags || !geom) continue;
      const props = {};
      for (const q = new Pb(tags); q.more;) { const k = keys[q.varint()]; props[k] = vals[q.varint()]; }
      emit({ layer, props, type, extent, parts: () => shape(geom) });
    }
  }
}

function shape(geom) {
  const parts = [];
  let x = 0, y = 0, part = null;
  for (const q = new Pb(geom); q.more;) {
    const cmd = q.varint(), op = cmd & 7, count = Math.floor(cmd / 8);
    if (op === 7) { if (part) part.push(part[0]); continue; }
    for (let i = 0; i < count; i++) {
      x += zigzag(q.varint()); y += zigzag(q.varint());
      if (op === 1) { part = [[x, y]]; parts.push(part); } else part.push([x, y]);
    }
  }
  return parts;
}

/** The map file, read tile by tile. */
export class MapTiles {
  constructor(file) {
    const fd = fs.openSync(file, 'r');
    this.pm = new PMTiles({
      getKey: () => file,
      getBytes: async (offset, length) => {
        const b = Buffer.alloc(length);
        fs.readSync(fd, b, 0, length, offset);
        return { data: b.buffer.slice(b.byteOffset, b.byteOffset + length) };
      },
    });
  }
  /** Calls onTile(bytes, z, x, y) for every most-detailed tile touching [west, south, east, north]. */
  async eachTile([w, s, e, n], onTile) {
    const z = (await this.pm.getHeader()).maxZoom, size = 2 ** z;
    const tx = (lon) => Math.floor(((lon + 180) / 360) * size);
    const ty = (lat) => { const q = Math.sin((lat * Math.PI) / 180); return Math.floor((0.5 - Math.log((1 + q) / (1 - q)) / (4 * Math.PI)) * size); };
    const jobs = [];
    for (let x = tx(w); x <= tx(e); x++) for (let y = ty(n); y <= ty(s); y++) jobs.push([x, y]);
    for (let i = 0; i < jobs.length; i += 64) {
      await Promise.all(jobs.slice(i, i + 64).map(async ([x, y]) => {
        const t = await this.pm.getZxy(z, x, y);
        if (t) onTile(new Uint8Array(t.data), z, x, y);
      }));
    }
  }
}
