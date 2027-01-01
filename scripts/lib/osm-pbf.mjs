// Minimal streaming reader for OpenStreetMap .osm.pbf files (pure Node).
// Supports zlib/raw blobs, dense + plain nodes and ways. Relations are skipped.
import fs from 'node:fs';
import zlib from 'node:zlib';

// ---------- protobuf primitives ----------
class Reader {
  constructor(buf, pos = 0, end = buf.length) { this.buf = buf; this.pos = pos; this.end = end; }
  varint() {
    const b = this.buf;
    let byte = b[this.pos++];
    if (byte < 0x80) return byte;
    let val = byte & 0x7f, mult = 128;
    do {
      byte = b[this.pos++];
      val += (byte & 0x7f) * mult;
      mult *= 128;
    } while (byte >= 0x80);
    return val;
  }
  svarint() { const n = this.varint(); return n % 2 === 0 ? n / 2 : -(n + 1) / 2; }
  skip(wire) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) { const len = this.varint(); this.pos += len; }
    else if (wire === 5) this.pos += 4;
    else throw new Error(`Unsupported wire type ${wire}`);
  }
  bytesRange() { const len = this.varint(); const s = this.pos; this.pos += len; return [s, this.pos]; }
}

function packedVarints(buf, [s, e], signed, delta) {
  const r = new Reader(buf, s, e);
  const out = [];
  let acc = 0;
  while (r.pos < e) {
    const v = signed ? r.svarint() : r.varint();
    acc = delta ? acc + v : v;
    out.push(acc);
  }
  return out;
}

const int64 = (n) => (n >= 2 ** 63 ? n - 2 ** 64 : n);

// ---------- blocks ----------
function parseStringTable(buf, [s, e]) {
  const r = new Reader(buf, s, e);
  const strings = [];
  while (r.pos < e) {
    const key = r.varint();
    if (key >> 3 === 1 && (key & 7) === 2) { const [a, b] = r.bytesRange(); strings.push(buf.toString('utf8', a, b)); }
    else r.skip(key & 7);
  }
  return strings;
}

function parseDense(buf, [s, e], block, onNode) {
  const r = new Reader(buf, s, e);
  let ids, lats, lons;
  while (r.pos < e) {
    const key = r.varint(), f = key >> 3;
    if (f === 1) ids = packedVarints(buf, r.bytesRange(), true, true);
    else if (f === 8) lats = packedVarints(buf, r.bytesRange(), true, true);
    else if (f === 9) lons = packedVarints(buf, r.bytesRange(), true, true);
    else r.skip(key & 7);
  }
  if (!ids) return;
  const { gran, latOff, lonOff } = block;
  for (let i = 0; i < ids.length; i++) {
    onNode(ids[i], (latOff + gran * lats[i]) / 1e9, (lonOff + gran * lons[i]) / 1e9);
  }
}

function parseNode(buf, [s, e], block, onNode) {
  const r = new Reader(buf, s, e);
  let id = 0, lat = 0, lon = 0;
  while (r.pos < e) {
    const key = r.varint(), f = key >> 3;
    if (f === 1) id = r.svarint();
    else if (f === 8) lat = r.svarint();
    else if (f === 9) lon = r.svarint();
    else r.skip(key & 7);
  }
  onNode(id, (block.latOff + block.gran * lat) / 1e9, (block.lonOff + block.gran * lon) / 1e9);
}

function parseWay(buf, [s, e], strings, onWay) {
  const r = new Reader(buf, s, e);
  let id = 0, keys = [], vals = [], refs = [];
  while (r.pos < e) {
    const key = r.varint(), f = key >> 3;
    if (f === 1) id = r.varint();
    else if (f === 2) keys = packedVarints(buf, r.bytesRange(), false, false);
    else if (f === 3) vals = packedVarints(buf, r.bytesRange(), false, false);
    else if (f === 8) refs = packedVarints(buf, r.bytesRange(), true, true);
    else r.skip(key & 7);
  }
  const tags = {};
  for (let i = 0; i < keys.length; i++) tags[strings[keys[i]]] = strings[vals[i]];
  onWay(id, tags, refs);
}

/** Parse one inflated PrimitiveBlock. Returns 'nodes' | 'ways' | 'other' (what it contained). */
function parsePrimitiveBlock(buf, { onNode, onWay, wantWayTags }) {
  const r = new Reader(buf);
  const groups = [];
  let strRange = null;
  const block = { gran: 100, latOff: 0, lonOff: 0 };
  while (r.pos < buf.length) {
    const key = r.varint(), f = key >> 3;
    if (f === 1) strRange = r.bytesRange();
    else if (f === 2) groups.push(r.bytesRange());
    else if (f === 17) block.gran = r.varint();
    else if (f === 19) block.latOff = int64(r.varint()); // int64 (two's complement), almost always 0
    else if (f === 20) block.lonOff = int64(r.varint());
    else r.skip(key & 7);
  }
  let strings = null;
  let kind = 'other';
  for (const g of groups) {
    const gr = new Reader(buf, g[0], g[1]);
    while (gr.pos < g[1]) {
      const key = gr.varint(), f = key >> 3;
      if (f === 2) { kind = 'nodes'; const rng = gr.bytesRange(); if (onNode) parseDense(buf, rng, block, onNode); }
      else if (f === 1) { kind = 'nodes'; const rng = gr.bytesRange(); if (onNode) parseNode(buf, rng, block, onNode); }
      else if (f === 3) {
        kind = 'ways';
        const rng = gr.bytesRange();
        if (onWay) {
          if (!strings) strings = parseStringTable(buf, strRange);
          if (wantWayTags) parseWay(buf, rng, strings, onWay);
        }
      } else { if (f === 4 && kind === 'other') kind = 'relations'; gr.skip(key & 7); }
    }
  }
  return kind;
}

/**
 * Iterate an .osm.pbf file.
 *   onNode(id, lat, lon), onWay(id, tags, refs)
 *   only: optional Set of blob indexes to visit (others skipped without inflating)
 * Returns array of block kinds by blob index (for skipping in later passes).
 */
export function readPbf(file, { onNode, onWay, only, onProgress } = {}) {
  const fd = fs.openSync(file, 'r');
  const size = fs.fstatSync(fd).size;
  const lenBuf = Buffer.alloc(4);
  let pos = 0, index = -1;
  const kinds = [];
  let hdrBuf = Buffer.alloc(1024), blobBuf = Buffer.alloc(1 << 20);
  try {
    while (pos < size) {
      fs.readSync(fd, lenBuf, 0, 4, pos);
      const hlen = lenBuf.readUInt32BE(0);
      pos += 4;
      if (hlen > hdrBuf.length) hdrBuf = Buffer.alloc(hlen);
      fs.readSync(fd, hdrBuf, 0, hlen, pos);
      pos += hlen;
      const hr = new Reader(hdrBuf, 0, hlen);
      let type = '', dataSize = 0;
      while (hr.pos < hlen) {
        const key = hr.varint(), f = key >> 3;
        if (f === 1) { const [a, b] = hr.bytesRange(); type = hdrBuf.toString('utf8', a, b); }
        else if (f === 3) dataSize = hr.varint();
        else hr.skip(key & 7);
      }
      const blobPos = pos;
      pos += dataSize;
      if (type !== 'OSMData') continue;
      index++;
      if (only && !only.has(index)) { kinds[index] = 'skipped'; continue; }
      if (dataSize > blobBuf.length) blobBuf = Buffer.alloc(dataSize);
      fs.readSync(fd, blobBuf, 0, dataSize, blobPos);
      const br = new Reader(blobBuf, 0, dataSize);
      let data = null;
      while (br.pos < dataSize) {
        const key = br.varint(), f = key >> 3;
        if (f === 1) { const [a, b] = br.bytesRange(); data = blobBuf.subarray(a, b); }
        else if (f === 3) { const [a, b] = br.bytesRange(); data = zlib.inflateSync(blobBuf.subarray(a, b)); }
        else if (f === 4 || f === 6 || f === 7) throw new Error('Unsupported PBF compression (lzma/lz4/zstd)');
        else br.skip(key & 7);
      }
      if (data) kinds[index] = parsePrimitiveBlock(data, { onNode, onWay, wantWayTags: !!onWay });
      if (onProgress) onProgress(pos / size);
    }
  } finally {
    fs.closeSync(fd);
  }
  return kinds;
}
