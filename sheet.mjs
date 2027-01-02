// Data for the printable grab sheet: the route, a backup that avoids it, and useful places on the way.
import { CATEGORIES } from './public/resources.js';

const R = 6371008.8, RAD = Math.PI / 180;
const NEAR = 30;       // metres: roads and paths this close to the route count as the same way
const OFF_ROUTE = { foot: 400, bike: 800, car: 1500 }; // metres, how far from the route a place may be
const PER_CATEGORY = 4;
// Lower = preferred when several places are about as close.
const PREFER = { hospital: 0.2, pharmacy: 0.6, clinic: 3, supermarket: 0.6, drinking_water: 0.5, water_point: 0.5 };

/** Straight pieces of a line, looked up by square. */
class LineIndex {
  constructor(coords, size) {
    const [lon0, lat0] = coords[Math.floor(coords.length / 2)];
    this.kx = RAD * R * Math.cos(lat0 * RAD); this.ky = RAD * R;
    this.lon0 = lon0; this.lat0 = lat0; this.size = size;
    this.cells = new Map();
    this.segs = [];
    this.length = 0;
    for (let i = 1; i < coords.length; i++) {
      const [ax, ay] = this.xy(...coords[i - 1]), [bx, by] = this.xy(...coords[i]);
      const len = Math.hypot(bx - ax, by - ay), id = this.segs.length;
      this.segs.push([ax, ay, bx, by, this.length, len]);
      this.length += len;
      const steps = Math.max(1, Math.ceil(len / (size / 2)));
      for (let k = 0; k <= steps; k++) {
        const key = this.key(ax + ((bx - ax) * k) / steps, ay + ((by - ay) * k) / steps);
        const list = this.cells.get(key);
        if (!list) this.cells.set(key, [id]); else if (list[list.length - 1] !== id) list.push(id);
      }
    }
  }
  // One scale for the whole line: east-west is off by a few per cent at the ends of a very long route.
  xy(lon, lat) { return [(lon - this.lon0) * this.kx, (lat - this.lat0) * this.ky]; }
  key(x, y) { return (Math.floor(x / this.size) + 50000) * 100000 + Math.floor(y / this.size) + 50000; }
  /** Closest point of the line within `size` metres: { off, along } or null. */
  closest(lon, lat) {
    const [x, y] = this.xy(lon, lat);
    let best = null;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      for (const id of this.cells.get(this.key(x + i * this.size, y + j * this.size)) || []) {
        const [ax, ay, bx, by, start, len] = this.segs[id];
        const t = len ? Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / (len * len))) : 0;
        const off = Math.hypot(ax + t * (bx - ax) - x, ay + t * (by - ay) - y);
        if (off <= this.size && (!best || off < best.off)) best = { off, along: start + t * len };
      }
    }
    return best;
  }
}

/** Marks the route's own edges, and those running beside it (other carriageway, pavement, towpath). */
function edgesAlong(router, legs, line) {
  const g = router.g, { west, south, cell, cols, rows } = g.grid;
  const marks = new Uint8Array(g.E);
  const squares = new Set();
  for (const leg of legs) for (const { e } of leg.pieces) {
    marks[e] = 1;
    for (const [lon, lat] of router.edgePoints(e)) {
      const c = Math.floor((lon - west) / cell), r = Math.floor((lat - south) / cell);
      if (c >= 0 && r >= 0 && c < cols && r < rows) squares.add(r * cols + c);
    }
  }
  for (const sq of squares) {
    for (let k = g.cellStart[sq]; k < g.cellStart[sq + 1]; k++) {
      const e = g.cellEdges[k];
      if (!marks[e] && router.edgePoints(e).every(([lon, lat]) => line.closest(lon, lat))) marks[e] = 1;
    }
  }
  return marks;
}

/** A second route that keeps off the first one where it can. Null if there is no real alternative. */
function backupRoute(router, legs, main, { points, mode }) {
  const avoid = edgesAlong(router, legs, new LineIndex(main.coordinates, NEAR));
  let plan;
  router.avoid = avoid;
  try { plan = router.plan(points, mode); } finally { router.avoid = null; }
  const route = router.describe(plan.legs, plan.snaps, mode);
  let same = 0;
  for (const leg of plan.legs) for (const { e, f0, f1 } of leg.pieces) if (avoid[e]) same += router.g.eLen[e] * Math.abs(f1 - f0);
  const shared = route.distance ? same / route.distance : 1;
  return shared > 0.85 ? null : { ...route, shared };
}

/** Useful places close to the route, spread along its length. */
function placesAlong(resources, coords, mode) {
  const line = new LineIndex(coords, OFF_ROUTE[mode]);
  let w = 180, s = 90, e = -180, n = -90;
  for (const [x, y] of coords) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  const padY = OFF_ROUTE[mode] / line.ky, padX = (OFF_ROUTE[mode] / line.kx) * 1.2;
  return CATEGORIES.map(({ id }) => {
    const best = new Array(PER_CATEGORY).fill(null);
    for (const p of resources.inBox(id, [w - padX, s - padY, e + padX, n + padY])) {
      const hit = line.closest(p.lon, p.lat);
      if (!hit) continue;
      const part = Math.min(PER_CATEGORY - 1, Math.floor((hit.along / (line.length || 1)) * PER_CATEGORY));
      const score = (hit.off + 50) * (PREFER[p.type] ?? 1);
      if (!best[part] || score < best[part].score) best[part] = { ...p, ...hit, score };
    }
    return { id, places: best.filter(Boolean).sort((a, b) => a.along - b.along).map(({ score, ...p }) => p) };
  });
}

export function sheet(router, resources, { points, mode }) {
  const { legs, snaps } = router.plan(points, mode);
  const main = router.describe(legs, snaps, mode);
  return {
    main,
    backup: backupRoute(router, legs, main, { points, mode }),
    places: resources && placesAlong(resources, main.coordinates, mode),
    dataDate: router.g.created,
  };
}
