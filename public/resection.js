// "Where am I?" from compass bearings to things you can recognise (resection).
import { toOSGB, fromOSGB, inGB } from './osgrid.js';

const RAD = Math.PI / 180, M_PER_DEG = RAD * 6371008.8;
export const BEARING_ERROR = 3; // degrees either way: hand-held compass, plus compass versus grid north

/** Flat coordinates in metres, y towards grid north (true north outside the OS grid). */
function plane(points) {
  if (points.every((p) => inGB(p.lat, p.lon))) {
    return { to: (p) => { const g = toOSGB(p.lat, p.lon); return [g.easting, g.northing]; }, from: (x, y) => fromOSGB(x, y) };
  }
  const { lat, lon } = points[0], k = M_PER_DEG * Math.cos(lat * RAD);
  return { to: (p) => [(p.lon - lon) * k, (p.lat - lat) * M_PER_DEG], from: (x, y) => [lat + y / M_PER_DEG, lon + x / k] };
}

/**
 * landmarks: [{ lat, lon, bearing }], bearing in degrees from you to the landmark.
 * Returns { error } or { lat, lon, radius, area, agree }: radius in metres and area (a ring of
 * [lon, lat]) cover the likely error; agree is false if the bearings contradict each other. Two
 * bearings always agree, and three can't show which one is wrong.
 */
export function resect(landmarks) {
  const pl = plane(landmarks);
  const L = landmarks.map((p) => { const [x, y] = pl.to(p), b = p.bearing * RAD; return { x, y, sx: Math.sin(b), sy: Math.cos(b) }; });
  let widest = 0;
  for (const a of L) for (const b of L) widest = Math.max(widest, Math.abs(a.sx * b.sy - a.sy * b.sx));
  if (widest < Math.sin(15 * RAD)) return { error: 'These bearings are too close to the same line. Pick landmarks further apart, ideally about 90° from each other.' };
  // Least squares on the distance from each sight line, then again weighting near landmarks more:
  // an error of a few degrees matters less for something close by.
  let x = 0, y = 0, A, B, C;
  let weights = L.map(() => 1);
  const [ox, oy] = [L[0].x, L[0].y];
  for (let pass = 0; pass < 12; pass++) {
    A = B = C = 0;
    let p = 0, q = 0;
    L.forEach((l, i) => {
      const nx = l.sy, ny = -l.sx, w = weights[i], d = nx * (l.x - ox) + ny * (l.y - oy);
      A += w * nx * nx; B += w * nx * ny; C += w * ny * ny;
      p += w * nx * d; q += w * ny * d;
    });
    const det = A * C - B * B;
    x = ox + (C * p - B * q) / det; y = oy + (A * q - B * p) / det;
    weights = L.map((l) => 1 / (Math.max(20, Math.hypot(l.x - x, l.y - y)) * BEARING_ERROR * RAD) ** 2);
  }
  if (L.some((l) => (l.x - x) * l.sx + (l.y - y) * l.sy < 0)) {
    return { error: 'These bearings don’t meet. Check that each one is from you to the landmark, and that the landmarks are the right ones.' };
  }
  const misfit = L.reduce((sum, l, i) => sum + (l.sy * (l.x - x) - l.sx * (l.y - y)) ** 2 * weights[i], 0);
  const limit = [Infinity, 3.84, 5.99, 7.81, 9.49][Math.min(4, L.length - 2)]; // chi-squared, 95%
  // 95% error ellipse.
  const mean = (A + C) / 2, diff = Math.hypot((A - C) / 2, B), t = 0.5 * Math.atan2(2 * B, A - C);
  const small = 2.45 / Math.sqrt(mean + diff), large = 2.45 / Math.sqrt(mean - diff);
  const area = Array.from({ length: 49 }, (_, i) => {
    const a = (i / 48) * 2 * Math.PI, u = small * Math.cos(a), v = large * Math.sin(a);
    const [la, lo] = pl.from(x + u * Math.cos(t) - v * Math.sin(t), y + u * Math.sin(t) + v * Math.cos(t));
    return [lo, la];
  });
  const [lat, lon] = pl.from(x, y);
  return { lat, lon, radius: large, area, agree: misfit <= limit };
}
