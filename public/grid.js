// The Ordnance Survey National Grid: lines on the map, and the margin round it. The margin works like
// the edge of a paper map: each black or white bar is one grid square, so it is also the scale.
import { toOSGB, fromOSGB, inGB, squareLetters } from './osgrid.js';

const SQUARES = 'HP HT HU HW HX HY HZ NA NB NC ND NF NG NH NJ NK NL NM NN NO NR NS NT NU NW NX NY NZ OV SC SD SE SH SJ SK SM SN SO SP SR SS ST SU SV SW SX SY SZ TA TF TG TL TM TQ TR TV'.split(' ');
const ON_LAND = new Set(SQUARES);
const BIG = 100000;
const collection = (features) => ({ type: 'FeatureCollection', features });
const lngLat = (e, n) => { const [lat, lon] = fromOSGB(e, n); return [lon, lat]; };
const onGrid = ([lon, lat]) => inGB(lat, lon);
const feature = (type, coordinates, properties) => ({ type: 'Feature', geometry: { type, coordinates }, properties });

// ---------- lines on the map ----------
/** 100 km and 10 km lines for the whole of Great Britain, plus the letters of each square. */
function wholeGrid() {
  const lines = [], letters = [];
  // Broken where a line crosses Northern Ireland, which has a grid of its own.
  const add = (points, size) => {
    let run = [];
    for (const p of [...points, null]) {
      if (p && onGrid(p)) { run.push(p); continue; }
      if (run.length > 1) lines.push(feature('LineString', run, { size }));
      run = [];
    }
  };
  const steps = Array.from({ length: 11 }, (_, i) => i * 10000);
  for (let n = 0; n < 1300000; n += BIG) {
    for (let e = 0; e < 700000; e += BIG) {
      const name = squareLetters(e, n);
      if (!ON_LAND.has(name)) continue;
      const middle = lngLat(e + BIG / 2, n + BIG / 2);
      if (onGrid(middle)) letters.push(feature('Point', middle, { name }));
      for (const k of steps) {
        // The far edges belong to the next square, if there is one.
        if (k < BIG || !ON_LAND.has(squareLetters(e + BIG, n))) add(steps.map((s) => lngLat(e + k, n + s)), k % BIG ? 10 : 100);
        if (k < BIG || !ON_LAND.has(squareLetters(e, n + BIG))) add(steps.map((s) => lngLat(e + s, n + k)), k % BIG ? 10 : 100);
      }
    }
  }
  return { lines: collection(lines), letters: collection(letters) };
}

/** 1 km (and close in, 100 m) lines around what is on screen. */
function fineGrid(map) {
  const zoom = map.getZoom();
  if (zoom < 10.5) return collection([]);
  const b = map.getBounds(), corners = [b.getNorthWest(), b.getNorthEast(), b.getSouthWest(), b.getSouthEast()].map((c) => toOSGB(c.lat, c.lng));
  const range = (key) => { const v = corners.map((c) => c[key]), lo = Math.min(...v), hi = Math.max(...v), spare = (hi - lo) / 2; return [lo - spare, hi + spare]; };
  const [e0, e1] = range('easting'), [n0, n1] = range('northing');
  const out = [];
  const add = (step, size, skip) => {
    const up = (v) => Math.ceil(v / step) * step;
    const line = (fixed, from, to, at) => {
      if (fixed % skip === 0) return;
      const pts = Array.from({ length: 9 }, (_, i) => at(from + ((to - from) * i) / 8));
      if (pts.every(onGrid)) out.push(feature('LineString', pts, { size }));
    };
    for (let e = up(e0); e <= e1; e += step) line(e, n0, n1, (n) => lngLat(e, n));
    for (let n = up(n0); n <= n1; n += step) line(n, e0, e1, (e) => lngLat(e, n));
  };
  add(1000, 1, 10000);
  if (zoom >= 14.5) add(100, 0.1, 1000);
  return collection(out);
}

export function addGrid({ map, addLayer, css, visible }) {
  const { lines, letters } = wholeGrid();
  map.addSource('grid', { type: 'geojson', data: lines });
  map.addSource('grid-fine', { type: 'geojson', data: fineGrid(map) });
  map.addSource('grid-letters', { type: 'geojson', data: letters });
  const under = map.getStyle().layers.find((l) => l.type === 'symbol')?.id; // keeps place names on top
  const layout = { visibility: visible() ? 'visible' : 'none' };
  const line = (id, source, size, from, strength) => addLayer({ id, type: 'line', source, minzoom: from, filter: ['==', ['get', 'size'], size], layout },
    () => ({ 'line-color': css('--grid'), 'line-width': size === 100 ? 1.4 : 0.8, 'line-opacity': ['interpolate', ['linear'], ['zoom'], from, from ? 0 : strength, from + 1, strength] }), under);
  line('grid-100m', 'grid-fine', 0.1, 14.5, 0.45);
  line('grid-1', 'grid-fine', 1, 10.5, 0.6);
  line('grid-10', 'grid', 10, 7.3, 0.7);
  line('grid-100', 'grid', 100, 0, 0.9);
  addLayer({ id: 'grid-names', type: 'symbol', source: 'grid-letters', maxzoom: 9,
    layout: { ...layout, 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Medium'], 'text-size': ['interpolate', ['linear'], ['zoom'], 4, 11, 8, 46], 'text-allow-overlap': true, 'text-ignore-placement': true } },
  () => ({ 'text-color': css('--grid'), 'text-opacity': 0.45 }), under);
  map.on('moveend', () => map.getSource('grid-fine').setData(fineGrid(map)));
  return { show: (on) => ['grid-100m', 'grid-1', 'grid-10', 'grid-100', 'grid-names'].forEach((id) => map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none')) };
}

// ---------- the margin ----------
const STEPS = [10, 100, 1000, 10000, BIG];
const sizeName = (m) => (m < 1000 ? `${m} m` : `${m / 1000} km`);
const mod = (v, m) => ((v % m) + m) % m;

/** Draws the margin on a canvas that sits round the map. pointer() gives the [lng, lat] to mark, or null. */
export function createMargin({ canvas, map, css, pointer, onScale }) {
  const ctx = canvas.getContext('2d');
  let queued = false, lastStep = 0;

  /** Grid position every few pixels along one edge of the map. */
  function walk(length, at) {
    const count = Math.max(2, Math.ceil(length / 40));
    const pts = Array.from({ length: count + 1 }, (_, i) => {
      const p = (length * i) / count, ll = map.unproject(at(p)), { easting, northing } = toOSGB(ll.lat, ll.lng);
      return { p, easting, northing, gb: inGB(ll.lat, ll.lng) };
    });
    // A turned map can have eastings up its side, so use whichever changes most along this edge.
    const change = (k) => Math.abs(pts[count][k] - pts[0][k]);
    const axis = change('easting') >= change('northing') ? 'easting' : 'northing';
    return { axis, pts: pts.map((q) => ({ p: q.p, v: q[axis], gb: q.gb })) };
  }
  /** Where multiples of step fall along the edge. */
  function crossings(pts, step) {
    const out = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], lo = Math.min(a.v, b.v), hi = Math.max(a.v, b.v);
      for (let v = Math.ceil(lo / step) * step; v < hi; v += step) out.push({ p: a.p + ((b.p - a.p) * (v - a.v)) / (b.v - a.v), v, gb: a.gb && b.gb });
    }
    return out.sort((x, y) => x.p - y.p);
  }

  function draw() {
    queued = false;
    const W = canvas.clientWidth, H = canvas.clientHeight, ratio = devicePixelRatio || 1;
    if (!W || !H) return; // also when map details are off, which hides the canvas
    if (canvas.width !== Math.round(W * ratio) || canvas.height !== Math.round(H * ratio)) { canvas.width = Math.round(W * ratio); canvas.height = Math.round(H * ratio); }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const band = parseFloat(css('--margin')), bar = Math.round(band * 0.28), w = W - band * 2, h = H - band * 2;
    const paper = css('--paper'), ink = css('--ink'), mark = css('--mark'), onMark = css('--on-mark'), font = css('--font'), roomy = band >= 22;
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, W, band); ctx.fillRect(0, H - band, W, band); ctx.fillRect(0, 0, band, H); ctx.fillRect(W - band, 0, band, H);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';

    const perPx = (78271.517 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / 2 ** map.getZoom();
    const step = STEPS.find((s) => s / perPx >= 34) ?? BIG;
    if (step !== lastStep) { lastStep = step; onScale(step, sizeName(step)); }
    const digits = Math.max(2, 5 - Math.log10(step)); // "32" for a 1 km line, "325" for a 100 m one
    const label = (v) => (step === BIG ? String(v / 1000) : String(Math.round(mod(v, BIG) / 10 ** (5 - digits))).padStart(digits, '0'));
    const finer = Math.max(1, step / 10), flagDigits = 5 - Math.log10(finer);
    const at = pointer(), here = at && toOSGB(at[1], at[0]), hereGB = at && inGB(at[1], at[0]);

    // across: the edge runs left to right. near: top or left.
    for (const [across, near] of [[true, true], [true, false], [false, true], [false, false]]) {
      const length = across ? w : h;
      const { axis, pts } = walk(length, (p) => (across ? [p, near ? 0 : h] : [near ? 0 : w, p]));
      const put = (p, depth, fn) => { // depth: distance out from the map
        const d = near ? band - depth : (across ? H : W) - band + depth;
        across ? fn(band + p, d) : fn(d, band + p);
      };
      const box = (p0, p1, d0, d1) => {
        const a = near ? band - d1 : (across ? H : W) - band + d0;
        across ? ctx.fillRect(band + p0, a, p1 - p0, d1 - d0) : ctx.fillRect(a, band + p0, d1 - d0, p1 - p0);
      };
      const cuts = crossings(pts, step), edges = [{ p: 0, v: pts[0].v }, ...cuts, { p: length, v: pts[pts.length - 1].v }];
      ctx.fillStyle = ink;
      box(0, length, 0, 1);
      box(0, length, bar, bar + 1);
      for (let i = 1; i < edges.length; i++) if (mod(Math.floor((edges[i - 1].v + edges[i].v) / 2 / step), 2)) box(edges[i - 1].p, edges[i].p, 0, bar);
      if (roomy && finer / perPx >= 7) for (const c of crossings(pts, finer)) box(c.p - 0.5, c.p + 0.5, bar, bar + 3);
      if (roomy) {
        ctx.font = `600 12px ${font}`;
        for (const c of cuts) if (c.gb && c.p > 8 && c.p < length - 8) put(c.p, bar + (band - bar) / 2 + 1, (x, y) => ctx.fillText(label(c.v), x, y + 0.5));
      }
      // Flag showing the figures to read off for the marked point.
      const target = hereGB && here[axis];
      const i = target ? pts.findIndex((q, k) => k && (pts[k - 1].v - target) * (q.v - target) <= 0) : -1;
      if (i > 0) {
        const a = pts[i - 1], b = pts[i], p = a.p + ((b.p - a.p) * (target - a.v)) / (b.v - a.v || 1);
        const text = step === BIG ? String(Math.floor(target / 1000)) : String(Math.floor(mod(target, BIG) / finer)).padStart(flagDigits, '0');
        ctx.fillStyle = mark;
        box(p - 1.5, p + 1.5, 0, bar + 1);
        if (roomy) {
          ctx.font = `700 12px ${font}`;
          const half = across ? ctx.measureText(text).width / 2 + 4 : 8, mid = Math.min(length - half, Math.max(half, p));
          box(mid - half, mid + half, bar + 1, band);
          ctx.fillStyle = onMark;
          put(mid, bar + (band - bar) / 2 + 1, (x, y) => ctx.fillText(text, x, y + 0.5));
        }
      }
    }
    // The square's letters go in the corner, as on a paper map.
    const mid = map.getCenter(), c = toOSGB(mid.lat, mid.lng);
    if (roomy && inGB(mid.lat, mid.lng)) { ctx.fillStyle = ink; ctx.font = `700 13px ${font}`; ctx.fillText(squareLetters(c.easting, c.northing) ?? '', band / 2, band / 2 + 1); }
  }
  const redraw = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
  map.on('move', redraw);
  map.on('resize', redraw);
  return { redraw };
}
