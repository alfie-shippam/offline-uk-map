// "What can I get to?": everywhere within a time limit, as shaded areas plus the nearest resources.
import { CATEGORIES } from './public/resources.js';

const R = 6371008.8, RAD = Math.PI / 180;
const WALK = 4.8 / 3.6; // m/s, for the last bit between the road and a place
const CELLS = 350;      // detail of the shaded area: cells along its longer side
const MIN_CELL = 40;    // metres
const MAX_OFF_ROAD = 1000; // metres; places further from any usable road are not listed
const LISTED = 8, CHECK = 60, CHECK_MAX = 300; // per category: shown / always checked / checked at most

/** Fastest time in seconds to every junction within the limit. Returns { from, settled, timeTo(snap) }. */
function explore(router, lon, lat, mode, limit) {
  const g = router.g, { dist, stamp, done } = router;
  let from = router.snap(lon, lat, mode);
  if (from && !router.connected(from.e, mode)) {
    // Cut-off bit of path: use the wider network if it is close. (On a small island it won't be.)
    const main = router.snap(lon, lat, mode, true);
    if (main && main.d <= MAX_OFF_ROAD) from = main;
  }
  if (!from) throw Object.assign(new Error(`No ${mode === 'foot' ? 'path' : 'road'} found near here`), { status: 404 });
  const gen = ++router.gen;
  const time = (e, dir) => (router.edgeCost(e, dir, mode) < 0 ? -1 : router.edgeTime(e, mode));
  // One bucket per second: simpler and faster than a heap when the limit is known.
  const buckets = Array.from({ length: Math.floor(limit) + 1 }, () => []);
  const relax = (v, t) => {
    if (t > limit) return;
    if (stamp[v] !== gen) { stamp[v] = gen; dist[v] = Infinity; }
    if (t < dist[v]) { dist[v] = t; buckets[Math.floor(t)].push(v); }
  };
  const start = from.d / WALK;
  const f0 = time(from.e, 0), b0 = time(from.e, 1);
  if (f0 >= 0) relax(g.eTo[from.e], start + f0 * (1 - from.frac));
  if (b0 >= 0) relax(g.eFrom[from.e], start + b0 * from.frac);
  const settled = [];
  for (const bucket of buckets) {
    // Edges shorter than a second land in this same bucket, so a junction can improve after being
    // handled; it is then queued again. "done" only stops it being listed twice.
    for (let i = 0; i < bucket.length; i++) {
      const u = bucket[i], du = dist[u];
      if (done[u] !== gen) { done[u] = gen; settled.push(u); }
      for (let k = g.adjStart[u]; k < g.adjStart[u + 1]; k++) {
        const e = g.adj[k] >> 1, side = g.adj[k] & 1;
        const t = time(e, side);
        if (t >= 0) relax(side ? g.eFrom[e] : g.eTo[e], du + t);
      }
    }
  }
  const at = (v) => (stamp[v] === gen ? dist[v] : Infinity);
  const timeTo = (s) => {
    const f = time(s.e, 0), b = time(s.e, 1);
    let t = Infinity;
    if (f >= 0) t = Math.min(t, at(g.eFrom[s.e]) + f * s.frac);
    if (b >= 0) t = Math.min(t, at(g.eTo[s.e]) + b * (1 - s.frac));
    if (s.e === from.e) {
      if (f >= 0 && s.frac >= from.frac) t = Math.min(t, start + f * (s.frac - from.frac));
      if (b >= 0 && s.frac <= from.frac) t = Math.min(t, start + b * (from.frac - s.frac));
    }
    return t + s.d / WALK;
  };
  return { from, start, settled, time, timeTo };
}

/** Grid of the earliest arrival time in each cell touched by a reachable road. */
function rasterise(router, found, limit) {
  const g = router.g, { from, start, settled, time } = found;
  let w = from.point[0], e = w, s = from.point[1], n = s;
  for (const v of settled) {
    const x = g.vLon[v] * 1e-7, y = g.vLat[v] * 1e-7;
    if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y;
  }
  const mLat = RAD * R, mLon = mLat * Math.cos(((s + n) / 2) * RAD);
  // Roads that are only partly reachable can stick out a little: leave a margin.
  const size = Math.max((e - w) * mLon, (n - s) * mLat);
  const cell = Math.max(MIN_CELL, size / CELLS);
  const margin = cell * 5 + size * 0.03;
  const dx = cell / mLon, dy = cell / mLat;
  const west = w - margin / mLon, south = s - margin / mLat;
  const cols = Math.ceil((e - w + (2 * margin) / mLon) / dx), rows = Math.ceil((n - s + (2 * margin) / mLat) / dy);
  const grid = new Float32Array(cols * rows).fill(Infinity);
  const mark = (x, y, t) => {
    const c = Math.floor((x - west) / dx), r = Math.floor((y - south) / dy);
    // The outermost cells stay empty so every outline closes.
    if (c < 3 || r < 3 || c >= cols - 3 || r >= rows - 3) return;
    if (t < grid[r * cols + c]) grid[r * cols + c] = t;
  };
  // Walk along an edge from fraction f0 towards one end, marking cells until time runs out.
  const trace = (ed, dir, t0, f0) => {
    const total = time(ed, dir);
    if (total < 0 || (g.eFlags[ed] & router.FERRY)) return; // don't shade the sea
    const pts = router.piecePoints({ e: ed, f0, f1: dir === 0 ? 1 : 0 });
    const len = g.eLen[ed] || 1;
    let t = t0;
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
      const m = Math.hypot((bx - ax) * mLon, (by - ay) * mLat), dt = (total * m) / len;
      const steps = Math.max(1, Math.ceil(m / (cell / 2)));
      for (let k = 0; k <= steps; k++) {
        const q = k / steps;
        if (t + dt * q > limit) return;
        mark(ax + (bx - ax) * q, ay + (by - ay) * q, t + dt * q);
      }
      t += dt;
    }
  };
  trace(from.e, 0, start, from.frac);
  trace(from.e, 1, start, from.frac);
  for (const u of settled) {
    for (let k = g.adjStart[u]; k < g.adjStart[u + 1]; k++) {
      const ed = g.adj[k] >> 1, side = g.adj[k] & 1;
      const c = g.eLen[ed] < cell / 2;
      if (c) { // shorter than half a cell: its end points are enough
        if (time(ed, side) >= 0) mark(g.vLon[u] * 1e-7, g.vLat[u] * 1e-7, router.dist[u]);
      } else trace(ed, side, router.dist[u], side);
    }
  }
  return { grid, cols, rows, west, south, dx, dy };
}

/** Cells reached by time t, with the gaps between neighbouring streets filled in. */
function maskAt({ grid, cols, rows }, t) {
  let m = Uint8Array.from(grid, (v) => (v <= t ? 1 : 0));
  const grow = (src, want) => { // any neighbour equal to "want" makes the cell "want"
    const out = src.slice();
    for (let r = 1; r < rows - 1; r++) for (let c = 1; c < cols - 1; c++) {
      const i = r * cols + c;
      if (src[i] === want) continue;
      if (src[i - 1] === want || src[i + 1] === want || src[i - cols] === want || src[i + cols] === want
        || src[i - cols - 1] === want || src[i - cols + 1] === want || src[i + cols - 1] === want || src[i + cols + 1] === want) out[i] = want;
    }
    return out;
  };
  m = grow(grow(m, 1), 1);
  return grow(m, 0);
}

/** Outlines of a cell mask as GeoJSON MultiPolygon coordinates. Gaps of up to minHole cells are ignored. */
export function outline(mask, { cols, rows, west, south, dx, dy }, minHole = 40) {
  const on = (c, r) => mask[r * cols + c] === 1;
  // Number each connected patch, so that holes can be matched to the patch around them.
  const patch = new Int32Array(mask.length);
  let patches = 0;
  for (let i0 = 0; i0 < mask.length; i0++) {
    if (!mask[i0] || patch[i0]) continue;
    const stack = [i0];
    patch[i0] = ++patches;
    while (stack.length) {
      const i = stack.pop();
      for (const j of [i - 1, i + 1, i - cols, i + cols]) if (mask[j] && !patch[j]) { patch[j] = patches; stack.push(j); }
    }
  }
  // Boundary edges, directed with the filled cell on the left. Directions: 0 east, 1 north, 2 west, 3 south.
  const W = cols + 1, DC = [1, 0, -1, 0], DR = [0, 1, 0, -1];
  const edges = new Uint8Array(W * (rows + 1)); // bit per direction leaving each corner
  for (let r = 1; r < rows - 1; r++) for (let c = 1; c < cols - 1; c++) {
    if (!on(c, r)) continue;
    if (!on(c, r - 1)) edges[r * W + c] |= 1;
    if (!on(c + 1, r)) edges[r * W + c + 1] |= 2;
    if (!on(c, r + 1)) edges[(r + 1) * W + c + 1] |= 4;
    if (!on(c - 1, r)) edges[(r + 1) * W + c] |= 8;
  }
  const outers = new Map(), holes = [];
  for (let i0 = 0; i0 < edges.length; i0++) {
    while (edges[i0]) {
      let c = i0 % W, r = (i0 - c) / W;
      let d = 31 - Math.clz32(edges[i0]);
      // The filled cell to the left of the first edge tells which patch this outline belongs to.
      const id = patch[(d === 0 || d === 1 ? r : r - 1) * cols + (d === 0 || d === 3 ? c : c - 1)];
      const ring = [];
      let area = 0;
      for (;;) {
        const i = r * W + c;
        if (!(edges[i] & (1 << d))) {
          if (i === i0 && ring.length && !edges[i]) break;
          // Turn left first: at a corner where two patches touch, stay with the same one.
          const turn = [1, 3].map((t) => (d + t) % 4).find((t) => edges[i] & (1 << t));
          if (turn === undefined) break;
          if (i === i0 && ring.length) break;
          d = turn;
        } else if (i === i0 && ring.length) break;
        else {
          const left = (d + 1) % 4;
          if (ring.length && edges[i] & (1 << left)) d = left;
        }
        edges[i] &= ~(1 << d);
        ring.push([c, r, d]);
        const nc = c + DC[d], nr = r + DR[d];
        area += c * nr - nc * r;
        c = nc; r = nr;
      }
      area /= 2;
      if (area > 0) outers.set(id, [ring]);
      else if (area < -minHole) holes.push([id, ring]);
    }
  }
  for (const [id, ring] of holes) outers.get(id)?.push(ring);
  // Keep the corners only, then round them off once (Chaikin).
  const finish = (ring) => {
    const pts = ring.filter((p, i) => p[2] !== ring[(i + ring.length - 1) % ring.length][2]);
    const out = [];
    pts.forEach(([ax, ay], i) => {
      const [bx, by] = pts[(i + 1) % pts.length];
      for (const q of [0.25, 0.75]) out.push([+(west + (ax + (bx - ax) * q) * dx).toFixed(5), +(south + (ay + (by - ay) * q) * dy).toFixed(5)]);
    });
    out.push(out[0]);
    return out;
  };
  return [...outers.values()].map((rings) => rings.map(finish));
}

/** minutes: time limits to shade. resources: ResourceIndex or null. */
export function reach(router, resources, { lon, lat, mode, minutes }) {
  const limits = [...minutes].sort((a, b) => b - a);
  const limit = limits[0] * 60;
  const found = explore(router, lon, lat, mode, limit);
  const raster = rasterise(router, found, limit);
  const masks = limits.map((m) => maskAt(raster, m * 60));
  const areas = limits.map((m, i) => ({ minutes: m, coordinates: outline(masks[i], raster) }));

  const { cols, rows, west, south, dx, dy } = raster;
  const inside = (p) => {
    const c = Math.floor((p.lon - west) / dx), r = Math.floor((p.lat - south) / dy);
    return c >= 0 && r >= 0 && c < cols && r < rows && masks[0][r * cols + c] === 1;
  };
  const cosLat = Math.cos(lat * RAD);
  const crow = (p) => Math.hypot((p.lon - lon) * cosLat, p.lat - lat) * RAD * R;
  const categories = resources && CATEGORIES.map(({ id }) => {
    const all = resources.inBox(id, [west, south, west + cols * dx, south + rows * dy]).filter(inside);
    for (const p of all) p.crow = crow(p);
    all.sort((a, b) => a.crow - b.crow);
    const near = [];
    for (let i = 0; i < all.length && i < CHECK_MAX && !(i >= CHECK && near.length >= LISTED); i++) {
      const s = router.snap(all[i].lon, all[i].lat, mode);
      if (!s || s.d > MAX_OFF_ROAD) continue;
      const seconds = found.timeTo(s);
      if (seconds <= limit) near.push({ ...all[i], seconds: Math.round(seconds) });
    }
    near.sort((a, b) => a.seconds - b.seconds);
    return { id, count: all.length, nearest: near.slice(0, LISTED) };
  });
  return { mode, origin: found.from.point.map((v) => +v.toFixed(6)), areas, categories };
}
