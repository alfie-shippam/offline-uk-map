// "Where am I?" from what you can see: find the spots that have all those things close enough.
import { SIGHTS, DISTANCES, plainName } from './public/sights.js';
import { readFeatures } from './map-tiles.mjs';
import { outline } from './reach.mjs';

const M_PER_DEG = (Math.PI / 180) * 6371008.8;
const SPOTS = 8;

function matcher(clue) {
  if (clue.name) {
    const want = ` ${plainName(clue.name)} `;
    return (layer, p) => [p.name, p['name:en'], p.ref, p.shield_text].some((v) => v && ` ${plainName(v)} `.includes(want));
  }
  const { rules } = SIGHTS.find((s) => s.id === clue.sight);
  return (layer, p) => rules.some(([l, kinds, details]) => l === layer && kinds.includes(p.kind) && (!details || details.includes(p.kind_detail || '')));
}

/** Distance in cells from every cell to the nearest marked one (exact, two passes of parabolas). */
function distances(marks, cols, rows) {
  const INF = 1e12, out = new Float64Array(marks.length);
  for (let i = 0; i < marks.length; i++) out[i] = marks[i] ? 0 : INF;
  const n = Math.max(cols, rows), f = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  const pass = (start, step, len) => {
    for (let i = 0; i < len; i++) f[i] = out[start + i * step];
    let k = 0;
    v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < len; q++) {
      let s;
      for (;;) {
        s = (f[q] + q * q - f[v[k]] - v[k] * v[k]) / (2 * q - 2 * v[k]);
        if (s > z[k] || k === 0) break;
        k--;
      }
      if (s <= z[k]) { v[0] = q; z[0] = -INF; z[1] = INF; k = 0; continue; }
      k++;
      v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < len; q++) {
      while (z[k + 1] < q) k++;
      out[start + q * step] = (q - v[k]) ** 2 + f[v[k]];
    }
  };
  for (let c = 0; c < cols; c++) pass(c, cols, rows);
  for (let r = 0; r < rows; r++) pass(r * cols, 1, cols);
  for (let i = 0; i < out.length; i++) out[i] = out[i] >= INF / 2 ? Infinity : Math.sqrt(out[i]);
  return out;
}

/** clues: [{ sight | name, distance }]. radius in km around lon, lat. */
export async function locate(tiles, { lon, lat, radius, clues }) {
  const cell = Math.max(25, (radius * 1000) / 200);
  const limits = clues.map((c) => DISTANCES.find(([id]) => id === c.distance)[2]);
  // Things just outside the search area can still be seen from inside it.
  const half = radius * 1000 + Math.max(...limits) + 4 * cell;
  const dx = cell / (M_PER_DEG * Math.cos((lat * Math.PI) / 180)), dy = cell / M_PER_DEG;
  const cols = Math.ceil((2 * half) / cell), rows = cols;
  const west = lon - (cols / 2) * dx, south = lat - (rows / 2) * dy;

  const marks = clues.map(() => new Uint8Array(cols * rows));
  const tests = clues.map(matcher);
  const layers = new Set(['pois', 'roads', 'water', 'landuse', 'places']);
  await tiles.eachTile([west, south, west + cols * dx, south + rows * dy], (bytes, z, tx, ty) => {
    const size = 2 ** z;
    readFeatures(bytes, layers, ({ layer, props, type, extent, parts }) => {
      let pts = null;
      tests.forEach((test, i) => {
        if (!test(layer, props)) return;
        // Name labels of lakes and rivers sit at one point; for a kind of water, use its real shape.
        if (type === 1 && layer === 'water' && !clues[i].name) return;
        pts ??= parts().map((part) => part.map(([x, y]) => {
          const la = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + y / extent)) / size))) * 180) / Math.PI;
          return [(((tx + x / extent) / size) * 360 - 180 - west) / dx, (la - south) / dy];
        }));
        draw(marks[i], pts, type, cols, rows);
      });
    });
  });

  const found = marks.map((m) => m.some((v) => v));
  const dist = marks.map((m) => distances(m, cols, rows));
  const score = new Float32Array(cols * rows).fill(-1), all = new Uint8Array(cols * rows);
  let inArea = 0, matching = 0;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if (Math.hypot(c + 0.5 - cols / 2, r + 0.5 - rows / 2) * cell > radius * 1000) continue;
    const i = r * cols + c;
    let sum = 0, full = true;
    for (let k = 0; k < clues.length; k++) {
      const m = Math.max(0, dist[k][i] - 0.5) * cell, limit = limits[k]; // a cell counts from its edge
      if (m <= limit) sum += 1 - (0.1 * m) / limit;
      else { full = false; sum += Math.max(0, 0.8 * (1 - (m - limit) / (limit + 100))); } // people misjudge distance
    }
    inArea++;
    if (full) { all[i] = 1; matching++; }
    score[i] = sum + (full ? clues.length : 0);
  }

  // Best spots, kept apart from each other.
  const order = [];
  for (let i = 0; i < score.length; i++) if (score[i] > 0 && (all[i] || !matching)) order.push(i);
  order.sort((a, b) => score[b] - score[a]);
  const apart = Math.max(300, radius * 50) / cell, spots = [];
  for (const i of order) {
    const c = i % cols, r = (i - c) / cols;
    if (spots.some((s) => Math.hypot(s.c - c, s.r - r) < apart)) continue;
    spots.push({ c, r, lon: +(west + (c + 0.5) * dx).toFixed(6), lat: +(south + (r + 0.5) * dy).toFixed(6),
      clues: dist.map((d, k) => ({ metres: Number.isFinite(d[i]) ? Math.round(d[i] * cell) : null, ok: Math.max(0, d[i] - 0.5) * cell <= limits[k] })) });
    if (spots.length === SPOTS) break;
  }
  const areas = matching ? outline(all, { cols, rows, west, south, dx, dy }, 4) : [];
  return { full: matching > 0, patches: areas.length, share: matching / inArea, found, areas,
    spots: spots.map(({ c, r, ...s }) => s) };
}

/** Mark the cells a shape covers. Coordinates are in cells. */
function draw(mark, parts, type, cols, rows) {
  const put = (x, y) => { const c = Math.floor(x), r = Math.floor(y); if (c >= 0 && r >= 0 && c < cols && r < rows) mark[r * cols + c] = 1; };
  for (const part of parts) {
    put(...part[0]);
    for (let i = 1; i < part.length; i++) {
      const [ax, ay] = part[i - 1], [bx, by] = part[i], n = Math.ceil(Math.hypot(bx - ax, by - ay) * 2);
      for (let k = 1; k <= n; k++) put(ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n);
    }
  }
  if (type !== 3) return;
  let lo = Infinity, hi = -Infinity;
  for (const part of parts) for (const [, y] of part) { lo = Math.min(lo, y); hi = Math.max(hi, y); }
  for (let r = Math.max(0, Math.floor(lo)); r <= Math.min(rows - 1, hi); r++) {
    const y = r + 0.5, xs = [];
    for (const part of parts) for (let i = 1; i < part.length; i++) {
      const [ax, ay] = part[i - 1], [bx, by] = part[i];
      if ((ay > y) !== (by > y)) xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      for (let c = Math.max(0, Math.ceil(xs[i] - 0.5)); c <= Math.min(cols - 1, xs[i + 1] - 0.5); c++) mark[r * cols + c] = 1;
    }
  }
}
