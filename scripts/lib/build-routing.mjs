// Build the offline routing graph (car / bike / foot) from OpenStreetMap .osm.pbf extracts.
// Output: <dir>/graph.bin (typed-array sections) + <dir>/names.json
import fs from 'node:fs';
import path from 'node:path';
import { readPbf } from './osm-pbf.mjs';

// ---------- road classes ----------
// Index in this list is stored per edge ("cls"). Order matters for the server too (shared via graph header).
export const CLASSES = [
  'motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link',
  'tertiary', 'tertiary_link', 'unclassified', 'residential', 'living_street', 'service', 'road', 'track',
  'cycleway', 'path', 'bridleway', 'footway', 'pedestrian', 'steps', 'ferry',
];
const CLS = Object.fromEntries(CLASSES.map((c, i) => [c, i]));

// Typical travel speeds (km/h) when no maxspeed is tagged.
const CAR_SPEED = {
  motorway: 105, motorway_link: 60, trunk: 85, trunk_link: 50, primary: 65, primary_link: 45, secondary: 55,
  secondary_link: 40, tertiary: 45, tertiary_link: 35, unclassified: 40, residential: 30, living_street: 10,
  service: 15, road: 30, track: 12,
};
// How much of the speed limit is achieved on average (junctions, bends, traffic).
const SPEED_FACTOR = { motorway: 0.95, motorway_link: 0.8, trunk: 0.88, trunk_link: 0.8, primary: 0.8, secondary: 0.78 };
const BIKE_DEFAULT = new Set([
  'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link',
  'unclassified', 'residential', 'living_street', 'service', 'road', 'track', 'cycleway', 'path', 'bridleway',
]);
const FOOT_DEFAULT = new Set([
  'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link',
  'unclassified', 'residential', 'living_street', 'service', 'road', 'track', 'cycleway', 'path', 'bridleway',
  'footway', 'pedestrian', 'steps',
]);

const NO = new Set(['no', 'private', 'agricultural', 'forestry', 'delivery', 'military', 'emergency', 'discouraged', 'use_sidepath']);
const YES = new Set(['yes', 'designated', 'permissive', 'destination', 'customers', 'permit']);
function allowed(tags, keys, dflt) {
  for (const k of keys) {
    const v = tags[k];
    if (v === undefined) continue;
    if (NO.has(v)) return false;
    if (YES.has(v)) return true;
  }
  return dflt;
}

function parseMaxspeed(v) {
  if (!v) return null;
  if (/nsl_single/.test(v)) return 96.5;
  if (/nsl_dual|motorway/.test(v)) return 112.6;
  const m = v.match(/^(\d+(?:\.\d+)?)\s*(mph)?/);
  if (!m) return null;
  return m[2] ? Number(m[1]) * 1.609 : Number(m[1]);
}

function parseDuration(v) {
  if (!v) return 0;
  const p = v.split(':').map(Number);
  if (p.some(Number.isNaN)) return 0;
  return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p.length === 2 ? p[0] * 3600 + p[1] * 60 : p[0] * 60;
}

// Flags per edge
export const F = { CAR_F: 1, CAR_B: 2, BIKE_F: 4, BIKE_B: 8, FOOT: 16, FERRY: 32, ROUNDABOUT: 64, ISLAND: 128 };

function classify(tags) {
  const hw = tags.highway;
  const ferry = tags.route === 'ferry';
  if (!hw && !ferry) return null;
  if (hw && tags.area === 'yes') return null;
  const cls = ferry ? CLS.ferry : CLS[hw];
  if (cls === undefined) return null;

  let car, bike, foot;
  if (ferry) {
    car = allowed(tags, ['motorcar', 'motor_vehicle', 'vehicle'], false);
    bike = allowed(tags, ['bicycle', 'vehicle'], true);
    foot = allowed(tags, ['foot'], true);
  } else {
    car = allowed(tags, ['motorcar', 'motor_vehicle', 'vehicle', 'access'], hw in CAR_SPEED && hw !== 'track');
    bike = allowed(tags, ['bicycle', 'vehicle', 'access'], BIKE_DEFAULT.has(hw));
    foot = allowed(tags, ['foot', 'access'], FOOT_DEFAULT.has(hw));
    if (hw === 'motorway' || hw === 'motorway_link') { bike = tags.bicycle === 'yes'; foot = tags.foot === 'yes'; }
  }
  if (!car && !bike && !foot) return null;

  const ow = tags.oneway;
  const roundabout = tags.junction === 'roundabout' || tags.junction === 'circular';
  let fwd = true, bwd = true;
  if (ow === 'yes' || ow === '1' || ow === 'true' || ((hw === 'motorway' || roundabout) && ow !== 'no')) bwd = false;
  else if (ow === '-1' || ow === 'reverse') fwd = false;
  const bikeIgnoresOneway = tags['oneway:bicycle'] === 'no' || /opposite/.test(tags.cycleway || '') || tags['cycleway:left'] === 'opposite_lane';

  let flags = 0;
  if (car) flags |= (fwd ? F.CAR_F : 0) | (bwd ? F.CAR_B : 0);
  if (bike) flags |= (fwd || bikeIgnoresOneway ? F.BIKE_F : 0) | (bwd || bikeIgnoresOneway ? F.BIKE_B : 0);
  if (foot) flags |= F.FOOT;
  if (ferry) flags |= F.FERRY;
  if (roundabout) flags |= F.ROUNDABOUT;

  let speed;
  if (ferry) speed = 25;
  else {
    const base = CAR_SPEED[hw] ?? 20;
    const max = parseMaxspeed(tags.maxspeed);
    speed = max ? Math.min(max * (SPEED_FACTOR[hw] ?? 0.72), base * 1.3) : base;
    speed = Math.max(5, Math.min(120, speed));
  }
  const name = tags.name || (ferry ? 'Ferry' : '');
  const ref = tags.ref ? tags.ref.replace(/;/g, ' / ') : '';
  const label = name && ref && !ferry ? `${name} (${ref})` : name || ref;
  return { cls, flags, speed, label, duration: ferry ? parseDuration(tags.duration) : 0 };
}

// ---------- growable typed arrays ----------
class Grow {
  constructor(Type, cap = 1 << 16) { this.Type = Type; this.a = new Type(cap); this.n = 0; }
  push(v) {
    if (this.n === this.a.length) { const b = new this.Type(this.a.length * 2); b.set(this.a); this.a = b; }
    this.a[this.n++] = v;
  }
  done() { return this.a.subarray(0, this.n); }
}

function lowerBound(arr, v, lo = 0, hi = arr.length) {
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (arr[mid] < v) lo = mid + 1; else hi = mid; }
  return lo;
}

const R = 6371008.8, RAD = Math.PI / 180;
function distE7(lat1, lon1, lat2, lon2) {
  const y = (lat2 - lat1) * 1e-7 * RAD;
  const x = (lon2 - lon1) * 1e-7 * RAD * Math.cos(((lat1 + lat2) / 2) * 1e-7 * RAD);
  return Math.sqrt(x * x + y * y) * R;
}

// Douglas–Peucker on index list; returns kept intermediate indices (endpoints excluded).
function simplify(idx, lat, lon, tolM) {
  const n = idx.length;
  if (n <= 2) return [];
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const cos = Math.cos(lat[idx[0]] * 1e-7 * RAD);
  const k = 1e-7 * RAD * R;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = lon[idx[a]] * cos * k, ay = lat[idx[a]] * k, bx = lon[idx[b]] * cos * k, by = lat[idx[b]] * k;
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    let maxD = -1, maxI = -1;
    for (let i = a + 1; i < b; i++) {
      const px = lon[idx[i]] * cos * k, py = lat[idx[i]] * k;
      let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0;
      t = Math.max(0, Math.min(1, t));
      const ex = ax + t * dx - px, ey = ay + t * dy - py;
      const d = ex * ex + ey * ey;
      if (d > maxD) { maxD = d; maxI = i; }
    }
    if (maxD > tolM * tolM) { keep[maxI] = 1; stack.push([a, maxI], [maxI, b]); }
  }
  const out = [];
  for (let i = 1; i < n - 1; i++) if (keep[i]) out.push(idx[i]);
  return out;
}

// ---------- main ----------
export function buildRouting({ pbfs, outDir, bbox, log = console.log }) {
  const t0 = Date.now();
  const secs = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`;
  const [W, S, E, N] = bbox;

  // Pass 1: routable ways.
  const names = [''], nameIds = new Map([['', 0]]);
  const wayRefs = new Grow(Float64Array, 1 << 22);
  const wayStart = new Grow(Uint32Array, 1 << 20);
  const wFlags = new Grow(Uint8Array, 1 << 20), wSpeed = new Grow(Uint8Array, 1 << 20), wCls = new Grow(Uint8Array, 1 << 20);
  const wName = new Grow(Int32Array, 1 << 20), wDur = new Grow(Float32Array, 1 << 20);
  const seenWays = new Set();
  for (const file of pbfs) {
    const big = fs.statSync(file).size > 1e8;
    let last = 0;
    readPbf(file, {
      onWay(id, tags, refs) {
        if (refs.length < 2 || seenWays.has(id)) return;
        const c = classify(tags);
        if (!c) return;
        seenWays.add(id);
        wayStart.push(wayRefs.n);
        for (const r of refs) wayRefs.push(r);
        let nid = nameIds.get(c.label);
        if (nid === undefined) { nid = names.length; names.push(c.label); nameIds.set(c.label, nid); }
        wFlags.push(c.flags); wSpeed.push(Math.round(c.speed)); wCls.push(c.cls); wName.push(nid); wDur.push(c.duration);
      },
      onProgress(p) { if (p - last > 0.1 && big) { last = p; log(`  ${path.basename(file)}: reading roads ${(p * 100).toFixed(0)}%`); } },
    });
  }
  seenWays.clear();
  wayStart.push(wayRefs.n);
  const refs = wayRefs.done(), starts = wayStart.done();
  const nWays = starts.length - 1;
  log(`  ${nWays.toLocaleString()} roads/paths, ${refs.length.toLocaleString()} node references (${secs()})`);

  // Unique node ids.
  const ids = Float64Array.from(refs).sort();
  let N0 = 0;
  for (let i = 0; i < ids.length; i++) if (i === 0 || ids[i] !== ids[i - 1]) ids[N0++] = ids[i];
  const uniq = ids.subarray(0, N0);
  const refIdx = new Int32Array(refs.length);
  const count = new Uint8Array(N0);
  for (let w = 0; w < nWays; w++) {
    for (let k = starts[w]; k < starts[w + 1]; k++) {
      const i = lowerBound(uniq, refs[k]);
      refIdx[k] = i;
      const add = k === starts[w] || k === starts[w + 1] - 1 ? 2 : 1;
      count[i] = Math.min(255, count[i] + add);
    }
  }
  log(`  ${N0.toLocaleString()} distinct nodes (${secs()})`);

  // Pass 2: node coordinates (only those we need, inside the box).
  const MISSING = -2147483648;
  const lat = new Int32Array(N0).fill(MISSING), lon = new Int32Array(N0).fill(MISSING);
  for (const file of pbfs) {
    const big = fs.statSync(file).size > 1e8;
    let j = 0, last = 0;
    readPbf(file, {
      onNode(id, la, lo) {
        // Nodes come sorted by id within a file, so a moving pointer is O(n); re-seek if order breaks.
        if (j > 0 && uniq[j - 1] >= id) j = lowerBound(uniq, id);
        while (j < N0 && uniq[j] < id) j++;
        if (j < N0 && uniq[j] === id && la >= S && la <= N && lo >= W && lo <= E) {
          lat[j] = Math.round(la * 1e7);
          lon[j] = Math.round(lo * 1e7);
        }
      },
      onProgress(p) { if (p - last > 0.1 && big) { last = p; log(`  ${path.basename(file)}: reading coordinates ${(p * 100).toFixed(0)}%`); } },
    });
  }
  log(`  coordinates loaded (${secs()})`);

  // Build edges between junctions.
  const vtx = new Int32Array(N0).fill(-1);
  const vLat = new Grow(Int32Array, 1 << 20), vLon = new Grow(Int32Array, 1 << 20);
  const vid = (i) => { if (vtx[i] < 0) { vtx[i] = vLat.n; vLat.push(lat[i]); vLon.push(lon[i]); } return vtx[i]; };
  const eFrom = new Grow(Int32Array, 1 << 20), eTo = new Grow(Int32Array, 1 << 20), eLen = new Grow(Float32Array, 1 << 20);
  const eFlags = new Grow(Uint8Array, 1 << 20), eSpeed = new Grow(Uint8Array, 1 << 20), eCls = new Grow(Uint8Array, 1 << 20);
  const eName = new Grow(Int32Array, 1 << 20), eGeom = new Grow(Int32Array, 1 << 20);
  const gLat = new Grow(Int32Array, 1 << 22), gLon = new Grow(Int32Array, 1 << 22);

  for (let w = 0; w < nWays; w++) {
    const s = starts[w], e = starts[w + 1];
    let speed = wSpeed.a[w];
    if (wDur.a[w] > 0) {
      let total = 0;
      for (let k = s + 1; k < e; k++) {
        const a = refIdx[k - 1], b = refIdx[k];
        if (lat[a] !== MISSING && lat[b] !== MISSING) total += distE7(lat[a], lon[a], lat[b], lon[b]);
      }
      speed = Math.max(3, Math.min(60, Math.round((total / wDur.a[w]) * 3.6)));
    }
    let seg = [];
    let len = 0;
    const emit = () => {
      if (seg.length >= 2 && len > 0) {
        const a = seg[0], b = seg[seg.length - 1];
        eFrom.push(vid(a)); eTo.push(vid(b)); eLen.push(len);
        eFlags.push(wFlags.a[w]); eSpeed.push(speed); eCls.push(wCls.a[w]); eName.push(wName.a[w]);
        eGeom.push(gLat.n);
        for (const i of simplify(seg, lat, lon, 2)) { gLat.push(lat[i]); gLon.push(lon[i]); }
      }
      seg = [];
      len = 0;
    };
    for (let k = s; k < e; k++) {
      const i = refIdx[k];
      if (lat[i] === MISSING) { emit(); continue; }
      if (seg.length) len += distE7(lat[seg[seg.length - 1]], lon[seg[seg.length - 1]], lat[i], lon[i]);
      seg.push(i);
      if (seg.length > 1 && count[i] >= 2) { emit(); seg.push(i); }
    }
    emit();
  }
  eGeom.push(gLat.n);
  const V = vLat.n, Ecount = eFrom.n;
  log(`  graph: ${V.toLocaleString()} junctions, ${Ecount.toLocaleString()} road segments, ${gLat.n.toLocaleString()} shape points (${secs()})`);

  const from = eFrom.done(), to = eTo.done(), flags = eFlags.done();
  const vla = vLat.done(), vlo = vLon.done();

  // Adjacency (CSR): adj value = edge * 2 + (0: leave via 'from' side, 1: leave via 'to' side).
  const adjStart = new Int32Array(V + 1);
  for (let e = 0; e < Ecount; e++) { adjStart[from[e] + 1]++; if (to[e] !== from[e]) adjStart[to[e] + 1]++; }
  for (let v = 0; v < V; v++) adjStart[v + 1] += adjStart[v];
  const adj = new Int32Array(adjStart[V]);
  const fill = adjStart.slice(0, V);
  for (let e = 0; e < Ecount; e++) {
    adj[fill[from[e]]++] = e * 2;
    if (to[e] !== from[e]) adj[fill[to[e]]++] = e * 2 + 1;
  }

  // Mark small disconnected islands (private estates, unconnected paths) so snapping can avoid them.
  const comp = new Int32Array(V).fill(-1);
  const compSize = [];
  const stack = new Int32Array(V);
  for (let v0 = 0; v0 < V; v0++) {
    if (comp[v0] >= 0) continue;
    const c = compSize.length;
    let sp = 0, size = 0;
    stack[sp++] = v0;
    comp[v0] = c;
    while (sp) {
      const v = stack[--sp];
      size++;
      for (let k = adjStart[v]; k < adjStart[v + 1]; k++) {
        const e = adj[k] >> 1;
        const u = from[e] === v ? to[e] : from[e];
        if (comp[u] < 0) { comp[u] = c; stack[sp++] = u; }
      }
    }
    compSize.push(size);
  }
  let islands = 0;
  for (let e = 0; e < Ecount; e++) if (compSize[comp[from[e]]] < 300) { flags[e] |= F.ISLAND; islands++; }
  log(`  ${compSize.length.toLocaleString()} connected networks; largest ${Math.max(...compSize).toLocaleString()} junctions (${secs()})`);

  // Spatial grid of edges for snapping.
  const CELL = 0.01;
  const cols = Math.ceil((E - W) / CELL), rows = Math.ceil((N - S) / CELL);
  const geomStart = eGeom.done(), gla = gLat.done(), glo = gLon.done();
  const cellOf = (la, lo) => [Math.min(rows - 1, Math.max(0, Math.floor((la * 1e-7 - S) / CELL))), Math.min(cols - 1, Math.max(0, Math.floor((lo * 1e-7 - W) / CELL)))];
  const edgeCells = (e, cb) => {
    let minLa = Math.min(vla[from[e]], vla[to[e]]), maxLa = Math.max(vla[from[e]], vla[to[e]]);
    let minLo = Math.min(vlo[from[e]], vlo[to[e]]), maxLo = Math.max(vlo[from[e]], vlo[to[e]]);
    for (let g = geomStart[e]; g < geomStart[e + 1]; g++) {
      if (gla[g] < minLa) minLa = gla[g]; if (gla[g] > maxLa) maxLa = gla[g];
      if (glo[g] < minLo) minLo = glo[g]; if (glo[g] > maxLo) maxLo = glo[g];
    }
    const [r0, c0] = cellOf(minLa, minLo), [r1, c1] = cellOf(maxLa, maxLo);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) cb(r * cols + c);
  };
  const cellStart = new Int32Array(rows * cols + 1);
  for (let e = 0; e < Ecount; e++) edgeCells(e, (cell) => { cellStart[cell + 1]++; });
  for (let i = 0; i < rows * cols; i++) cellStart[i + 1] += cellStart[i];
  const cellEdges = new Int32Array(cellStart[rows * cols]);
  const cfill = cellStart.slice(0, rows * cols);
  for (let e = 0; e < Ecount; e++) edgeCells(e, (cell) => { cellEdges[cfill[cell]++] = e; });
  log(`  spatial index built (${secs()})`);

  // Write.
  fs.mkdirSync(outDir, { recursive: true });
  const sections = {
    vLat: vla, vLon: vlo, adjStart, adj,
    eFrom: from, eTo: to, eLen: eLen.done(), eFlags: flags, eSpeed: eSpeed.done(), eCls: eCls.done(), eName: eName.done(),
    eGeom: geomStart, gLat: gla, gLon: glo, cellStart, cellEdges,
  };
  const header = { version: 1, V, E: Ecount, classes: CLASSES, flags: F, grid: { west: W, south: S, cell: CELL, cols, rows }, bbox, created: new Date().toISOString(), sections: [] };
  let off = 0;
  for (const [name, arr] of Object.entries(sections)) {
    header.sections.push({ name, type: arr.constructor.name, offset: off, length: arr.length });
    off += Math.ceil(arr.byteLength / 8) * 8;
  }
  const headerBuf = Buffer.from(JSON.stringify(header));
  const prefix = Buffer.alloc(16);
  prefix.write('UKROUTE1', 0, 'ascii');
  const dataStart = Math.ceil((16 + headerBuf.length) / 8) * 8;
  prefix.writeUInt32LE(headerBuf.length, 8);
  prefix.writeUInt32LE(dataStart, 12);
  const tmp = path.join(outDir, 'graph.bin.tmp');
  const fd = fs.openSync(tmp, 'w');
  fs.writeSync(fd, prefix, 0, 16, 0);
  fs.writeSync(fd, headerBuf, 0, headerBuf.length, 16);
  for (const s of header.sections) {
    const arr = sections[s.name];
    fs.writeSync(fd, Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength), 0, arr.byteLength, dataStart + s.offset);
  }
  fs.closeSync(fd);
  fs.writeFileSync(path.join(outDir, 'names.json'), JSON.stringify(names));
  fs.renameSync(tmp, path.join(outDir, 'graph.bin'));
  const size = fs.statSync(path.join(outDir, 'graph.bin')).size;
  log(`Wrote routing graph: ${(size / 1e6).toFixed(0)} MB, ${names.length.toLocaleString()} road names (${secs()})`);
}
