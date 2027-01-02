// Offline route finding over the graph built by scripts/lib/build-routing.mjs.
// A* search (time-weighted) with snapping to the nearest usable road and turn-by-turn steps.
import fs from 'node:fs';
import path from 'node:path';

const TYPES = { Int32Array, Uint32Array, Float32Array, Float64Array, Uint8Array };
const R = 6371008.8, RAD = Math.PI / 180;

export function loadGraph(dir) {
  const buf = fs.readFileSync(path.join(dir, 'graph.bin'));
  if (buf.toString('ascii', 0, 8) !== 'UKROUTE1') throw new Error('Not a routing graph');
  const hlen = buf.readUInt32LE(8), dataStart = buf.readUInt32LE(12);
  const header = JSON.parse(buf.toString('utf8', 16, 16 + hlen));
  // Copy into an 8-byte aligned ArrayBuffer so typed-array views are valid.
  const ab = new ArrayBuffer(buf.length - dataStart);
  new Uint8Array(ab).set(buf.subarray(dataStart));
  const g = { ...header, names: JSON.parse(fs.readFileSync(path.join(dir, 'names.json'), 'utf8')) };
  for (const s of header.sections) g[s.name] = new TYPES[s.type](ab, s.offset, s.length);
  return g;
}

// ---------- per-mode costs (seconds) ----------
const MODES = {
  car: { fwd: 1, bwd: 2, maxSpeed: 115 / 3.6 },
  bike: { fwd: 4, bwd: 8, maxSpeed: 18 / 3.6 },
  foot: { fwd: 16, bwd: 16, maxSpeed: 5 / 3.6 },
};
const BIKE_FACTOR = {
  trunk: 2.5, trunk_link: 2.5, primary: 1.6, primary_link: 1.6, secondary: 1.3, secondary_link: 1.3, tertiary: 1.1,
  track: 1.4, path: 1.3, bridleway: 1.4, footway: 1.5, pedestrian: 1.5, steps: 5,
};
const AVOID_FACTOR = 4; // roads to avoid count as this many times slower when choosing a route
const CONNECTED_MIN = 300; // junctions; anything smaller counts as cut off (same limit as build-routing.mjs)
const FOOT_FACTOR = { steps: 1.6, trunk: 1.2, primary: 1.1, track: 1.05 };

export class Router {
  constructor(g) {
    this.g = g;
    const { V, classes } = g;
    this.dist = new Float64Array(V);
    this.prev = new Int32Array(V);
    this.stamp = new Uint32Array(V);
    this.done = new Uint32Array(V);
    this.gen = 0;
    this.connCache = {};
    this.avoid = null; // optional Uint8Array per edge: 1 = use only if the alternative is much longer
    this.FERRY = g.flags.FERRY;
    this.ISLAND = g.flags.ISLAND;
    this.ROUNDABOUT = g.flags.ROUNDABOUT;
    this.bikeF = Float32Array.from(classes, (c) => BIKE_FACTOR[c] ?? 1);
    this.footF = Float32Array.from(classes, (c) => FOOT_FACTOR[c] ?? 1);
    // Real-world travel time multipliers (surface/steps), separate from route preferences above.
    this.bikeSlow = Float32Array.from(classes, (c) => ({ track: 1.3, path: 1.3, bridleway: 1.4, footway: 1.6, pedestrian: 1.6, steps: 6 })[c] ?? 1);
    this.footSlow = Float32Array.from(classes, (c) => (c === 'steps' ? 1.6 : 1));
  }

  /** Expected travel time in seconds for a whole edge (what the user is told). */
  edgeTime(e, mode) {
    const g = this.g, f = g.eFlags[e], len = g.eLen[e];
    if (f & this.FERRY) return len / (g.eSpeed[e] / 3.6) + 600;
    if (mode === 'car') return len / (g.eSpeed[e] / 3.6);
    if (mode === 'bike') return (len / (16 / 3.6)) * this.bikeSlow[g.eCls[e]];
    return (len / (4.8 / 3.6)) * this.footSlow[g.eCls[e]];
  }

  /** Seconds to traverse a whole edge, or -1 if not allowed in that direction (dir 0: from->to). */
  edgeCost(e, dir, mode) {
    const g = this.g, f = g.eFlags[e];
    const bit = dir === 0 ? MODES[mode].fwd : MODES[mode].bwd;
    if (!(f & bit)) return -1;
    const len = g.eLen[e];
    if (f & this.FERRY) return len / (g.eSpeed[e] / 3.6) + 600; // + boarding time
    if (mode === 'car') return len / (g.eSpeed[e] / 3.6);
    if (mode === 'bike') return (len / (16 / 3.6)) * this.bikeF[g.eCls[e]];
    return (len / (4.8 / 3.6)) * this.footF[g.eCls[e]];
  }

  // ---------- geometry helpers ----------
  edgePoints(e) {
    const g = this.g;
    const pts = [[g.vLon[g.eFrom[e]] * 1e-7, g.vLat[g.eFrom[e]] * 1e-7]];
    for (let k = g.eGeom[e]; k < g.eGeom[e + 1]; k++) pts.push([g.gLon[k] * 1e-7, g.gLat[k] * 1e-7]);
    pts.push([g.vLon[g.eTo[e]] * 1e-7, g.vLat[g.eTo[e]] * 1e-7]);
    return pts;
  }

  /**
   * Whether an edge belongs to the wider network for this mode: you can get both away from it and
   * to it. The ISLAND flag ignores the mode, so it misses e.g. a footpath cars may use that only
   * joins other footpaths. Checked on demand, by looking for CONNECTED_MIN junctions each way.
   */
  connected(e, mode) {
    const cache = (this.connCache[mode] ??= new Map());
    let ok = cache.get(e);
    if (ok === undefined) {
      ok = this.spreads(e, mode, 0) && this.spreads(e, mode, 1);
      cache.set(e, ok);
    }
    return ok;
  }

  /** rev 0: can at least CONNECTED_MIN junctions be reached from the edge? rev 1: can they reach it? */
  spreads(e0, mode, rev) {
    const g = this.g, seen = new Set(), queue = [];
    const add = (v) => { if (!seen.has(v)) { seen.add(v); queue.push(v); } };
    if (this.edgeCost(e0, rev, mode) >= 0) add(g.eTo[e0]);
    if (this.edgeCost(e0, 1 - rev, mode) >= 0) add(g.eFrom[e0]);
    for (let i = 0; i < queue.length && queue.length < CONNECTED_MIN; i++) {
      for (let k = g.adjStart[queue[i]]; k < g.adjStart[queue[i] + 1]; k++) {
        const e = g.adj[k] >> 1, side = g.adj[k] & 1;
        if (this.edgeCost(e, side ^ rev, mode) >= 0) add(side ? g.eFrom[e] : g.eTo[e]);
      }
    }
    return queue.length >= CONNECTED_MIN;
  }

  /**
   * Nearest usable edge to [lon, lat] for a mode. Prefers the main connected network: a small
   * disconnected bit of road (private estate, unlinked path) is only used if nothing on the main
   * network is within 300 m more. mainOnly forces the main network.
   */
  snap(lon, lat, mode, mainOnly = false) {
    const g = this.g, { west, south, cell, cols, rows } = g.grid;
    const r0 = Math.floor((lat - south) / cell), c0 = Math.floor((lon - west) / cell);
    const cosLat = Math.cos(lat * RAD);
    const m = MODES[mode];
    const any = m.fwd | m.bwd;
    let bestAny = null, bestMain = null;
    const maxRing = mainOnly ? 60 : 25;
    for (let ring = 0; ring <= maxRing; ring++) {
      for (let r = r0 - ring; r <= r0 + ring; r++) {
        if (r < 0 || r >= rows) continue;
        for (let c = c0 - ring; c <= c0 + ring; c++) {
          if (c < 0 || c >= cols) continue;
          if (Math.max(Math.abs(r - r0), Math.abs(c - c0)) !== ring) continue;
          const cellIdx = r * cols + c;
          for (let k = g.cellStart[cellIdx]; k < g.cellStart[cellIdx + 1]; k++) {
            const e = g.cellEdges[k];
            const f = g.eFlags[e];
            if (!(f & any) || (f & this.FERRY)) continue;
            const island = !!(f & this.ISLAND);
            if (mainOnly && island) continue;
            const pts = this.edgePoints(e);
            let along = 0, cand = null;
            for (let i = 1; i < pts.length; i++) {
              const ax = pts[i - 1][0] * cosLat, ay = pts[i - 1][1], bx = pts[i][0] * cosLat, by = pts[i][1];
              const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
              const px = lon * cosLat, py = lat;
              let t = L2 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
              t = Math.max(0, Math.min(1, t));
              const qx = ax + t * dx, qy = ay + t * dy;
              const d = Math.hypot(qx - px, qy - py) * RAD * R;
              const segLen = Math.sqrt(L2) * RAD * R;
              if (!cand || d < cand.d) cand = { e, d, along: along + t * segLen, point: [qx / cosLat, qy] };
              along += segLen;
            }
            cand.frac = along ? cand.along / along : 0; // fraction of the edge from its 'from' end
            if (!bestAny || cand.d < bestAny.d) bestAny = cand;
            if (!island && (!bestMain || cand.d < bestMain.d) && this.connected(e, mode)) bestMain = cand;
          }
        }
      }
      // Anything in the next ring is at least this far away.
      const ringDist = ring * cell * RAD * R * Math.min(1, cosLat);
      if (bestMain && bestMain.d < ringDist) break;
      if (!mainOnly && bestAny && bestAny.d + 300 < ringDist) break;
    }
    if (mainOnly) return bestMain;
    if (bestMain && (!bestAny || bestMain.d <= bestAny.d + 300)) return bestMain;
    return bestAny;
  }

  /** Fastest path between two snapped points. Returns { cost, pieces: [{e, dir, f0, f1}] } or null. */
  path(a, b, mode) {
    const g = this.g;
    const { dist, prev, stamp, done } = this;
    const gen = ++this.gen;
    const heapK = [], heapV = [];
    const push = (k, v) => {
      let i = heapK.length;
      heapK.push(k); heapV.push(v);
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heapK[p] <= k) break;
        heapK[i] = heapK[p]; heapV[i] = heapV[p]; i = p;
      }
      heapK[i] = k; heapV[i] = v;
    };
    const pop = () => {
      const top = heapV[0];
      const k = heapK.pop(), v = heapV.pop();
      if (heapK.length) {
        let i = 0;
        const n = heapK.length;
        for (;;) {
          let c = 2 * i + 1;
          if (c >= n) break;
          if (c + 1 < n && heapK[c + 1] < heapK[c]) c++;
          if (heapK[c] >= k) break;
          heapK[i] = heapK[c]; heapV[i] = heapV[c]; i = c;
        }
        heapK[i] = k; heapV[i] = v;
      }
      return top;
    };
    const tLat = b.point[1], tLon = b.point[0], cosT = Math.cos(tLat * RAD);
    const vmax = MODES[mode].maxSpeed;
    const h = (v) => {
      const y = (g.vLat[v] * 1e-7 - tLat) * RAD, x = (g.vLon[v] * 1e-7 - tLon) * RAD * cosT;
      return (Math.sqrt(x * x + y * y) * R) / vmax;
    };
    const relax = (v, d, p) => {
      if (stamp[v] !== gen) { stamp[v] = gen; dist[v] = Infinity; }
      if (d < dist[v]) { dist[v] = d; prev[v] = p; push(d + h(v), v); }
    };

    // Start: leave the snapped point towards either end of its edge.
    const ea = a.e, eb = b.e;
    const cF = this.edgeCost(ea, 0, mode), cB = this.edgeCost(ea, 1, mode);
    if (cF >= 0) relax(g.eTo[ea], cF * (1 - a.frac), -2); // -2: start piece, travelling forward
    if (cB >= 0) relax(g.eFrom[ea], cB * a.frac, -3); //     -3: start piece, travelling backward

    // Target: arrive at an end of b's edge, then travel along it to the point.
    const tF = this.edgeCost(eb, 0, mode), tB = this.edgeCost(eb, 1, mode);
    const finishFrom = tF >= 0 ? tF * b.frac : -1;       // at eFrom[eb], go forward
    const finishTo = tB >= 0 ? tB * (1 - b.frac) : -1;   // at eTo[eb], go backward

    let best = Infinity, bestEnd = null;
    if (ea === eb) {
      if (b.frac >= a.frac && cF >= 0) { best = cF * (b.frac - a.frac); bestEnd = 'direct-f'; }
      if (b.frac < a.frac && cB >= 0) { best = cB * (a.frac - b.frac); bestEnd = 'direct-b'; }
    }
    let settled = 0;
    while (heapK.length) {
      const fk = heapK[0];
      if (fk >= best) break;
      const u = pop();
      if (done[u] === gen) continue;
      done[u] = gen;
      settled++;
      const du = dist[u];
      if (u === g.eFrom[eb] && finishFrom >= 0 && du + finishFrom < best) { best = du + finishFrom; bestEnd = 'from'; }
      if (u === g.eTo[eb] && finishTo >= 0 && du + finishTo < best) { best = du + finishTo; bestEnd = 'to'; }
      for (let k = g.adjStart[u]; k < g.adjStart[u + 1]; k++) {
        const ad = g.adj[k], e = ad >> 1, dir = ad & 1;
        let c = this.edgeCost(e, dir, mode);
        if (c < 0) continue;
        if (this.avoid && this.avoid[e]) c *= AVOID_FACTOR;
        const v = dir === 0 ? g.eTo[e] : g.eFrom[e];
        if (done[v] === gen && stamp[v] === gen) continue;
        relax(v, du + c, ad);
      }
    }
    if (!bestEnd) return null;

    // Reconstruct.
    const pieces = [];
    if (bestEnd === 'direct-f') pieces.push({ e: ea, dir: 0, f0: a.frac, f1: b.frac });
    else if (bestEnd === 'direct-b') pieces.push({ e: ea, dir: 1, f0: a.frac, f1: b.frac });
    else {
      if (bestEnd === 'from') pieces.push({ e: eb, dir: 0, f0: 0, f1: b.frac });
      else pieces.push({ e: eb, dir: 1, f0: 1, f1: b.frac });
      let v = bestEnd === 'from' ? g.eFrom[eb] : g.eTo[eb];
      for (;;) {
        const p = prev[v];
        if (p === -2) { pieces.push({ e: ea, dir: 0, f0: a.frac, f1: 1 }); break; }
        if (p === -3) { pieces.push({ e: ea, dir: 1, f0: a.frac, f1: 0 }); break; }
        const e = p >> 1, dir = p & 1;
        pieces.push({ e, dir, f0: dir === 0 ? 0 : 1, f1: dir === 0 ? 1 : 0 });
        v = dir === 0 ? g.eFrom[e] : g.eTo[e];
      }
      pieces.reverse();
    }
    return { cost: best, pieces, settled };
  }

  /** Points of an edge between fractions f0 -> f1 (in travel order). */
  piecePoints({ e, f0, f1 }) {
    const pts = this.edgePoints(e);
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + haversine(pts[i - 1], pts[i]));
    const total = cum[cum.length - 1] || 1;
    const at = (f) => {
      const d = f * total;
      let i = 1;
      while (i < pts.length - 1 && cum[i] < d) i++;
      const seg = cum[i] - cum[i - 1] || 1;
      const t = Math.max(0, Math.min(1, (d - cum[i - 1]) / seg));
      return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t];
    };
    const lo = Math.min(f0, f1), hi = Math.max(f0, f1);
    const out = [at(lo)];
    for (let i = 1; i < pts.length - 1; i++) if (cum[i] / total > lo && cum[i] / total < hi) out.push(pts[i]);
    out.push(at(hi));
    if (f1 < f0) out.reverse();
    return out;
  }

  /** Route through 2+ [lon, lat] waypoints. */
  route(points, mode = 'car') {
    const { legs, snaps } = this.plan(points, mode);
    return this.describe(legs, snaps, mode);
  }

  /** The edges to travel between each pair of waypoints, before they are turned into directions. */
  plan(points, mode) {
    if (!MODES[mode]) throw new Error(`Unknown mode ${mode}`);
    if (points.length < 2) throw new Error('Need at least two points');
    const snaps = points.map(([lon, lat]) => this.snap(lon, lat, mode));
    snaps.forEach((s, i) => { if (!s) throw Object.assign(new Error(`No ${mode === 'foot' ? 'path' : 'road'} found near stop ${i + 1}`), { status: 404 }); });
    const legs = [];
    for (let i = 0; i < snaps.length - 1; i++) {
      let p = this.path(snaps[i], snaps[i + 1], mode);
      if (!p) {
        // Maybe one end snapped onto a disconnected bit of road — retry snapping to the main network only.
        const a = this.snap(points[i][0], points[i][1], mode, true), b = this.snap(points[i + 1][0], points[i + 1][1], mode, true);
        if (a && b) p = this.path(a, b, mode);
      }
      if (!p) throw Object.assign(new Error(`No ${mode} route found between stop ${i + 1} and stop ${i + 2}`), { status: 404 });
      legs.push(p);
    }
    return { legs, snaps };
  }

  /** Fold tiny steps (slip roads, junction links) into the previous one, then merge "Continue" on the same road. */
  tidySteps(steps, from) {
    // Road number of a label: "Peel Road (A1)" -> "A1", "A3" -> "A3".
    const ref = (id) => {
      const label = this.g.names[id] || '';
      const m = label.match(/\(([^)]+)\)$/);
      if (m) return m[1];
      return /^[ABM]\d+[A-Z]?(\([MT]\))?$/.test(label) ? label : null;
    };
    for (let i = steps.length - 1; i > from; i--) {
      const st = steps[i];
      if (st.distance < 30 && !/ferry|roundabout/i.test(st.text)) {
        steps[i - 1].distance += st.distance;
        steps[i - 1].duration += st.duration;
        steps.splice(i, 1);
      }
    }
    for (let i = from + 1; i < steps.length; i++) {
      const st = steps[i], before = steps[i - 1];
      const same = st.nameId && (st.nameId === before.nameId || (ref(st.nameId) && ref(st.nameId) === ref(before.nameId)));
      if (st.text.startsWith('Continue') && same) {
        before.distance += st.distance;
        before.duration += st.duration;
        steps.splice(i--, 1);
      }
    }
    // "At the roundabout" + "Exit the roundabout onto X" -> one step.
    for (let i = from; i < steps.length - 1; i++) {
      const st = steps[i], next = steps[i + 1];
      if (st.text === 'At the roundabout' && next.text.startsWith('Exit the roundabout')) {
        const name = this.g.names[next.nameId];
        st.text = name ? `At the roundabout, take the exit onto ${name}` : 'At the roundabout, take the exit';
        st.distance += next.distance;
        st.duration += next.duration;
        st.nameId = next.nameId;
        st.roundabouts = 1;
        steps.splice(i + 1, 1);
      }
    }
    // Several roundabouts in a row along the same road -> one step.
    for (let i = from + 1; i < steps.length; i++) {
      const st = steps[i], before = steps[i - 1];
      const same = st.nameId && (st.nameId === before.nameId || (ref(st.nameId) && ref(st.nameId) === ref(before.nameId)));
      if (st.roundabouts && before.roundabouts && same) {
        before.roundabouts++;
        before.distance += st.distance;
        before.duration += st.duration;
        const more = before.roundabouts - 1;
        before.text = before.text.replace(/, then straight on at the next.*$/, '') + `, then straight on at the next ${more > 1 ? `${more} roundabouts` : 'roundabout'}`;
        steps.splice(i--, 1);
      }
    }
  }

  describe(legs, snaps, mode) {
    const g = this.g;
    const coords = [];
    const steps = [];
    let totalDist = 0, totalTime = 0;
    const legSummaries = [];
    legs.forEach((leg, li) => {
      let legDist = 0, legTime = 0;
      let cur = null; // current step being accumulated
      const legStart = steps.length;
      let prevBearing = null;
      leg.pieces.forEach((pc) => {
        const pts = this.piecePoints(pc);
        const frac = Math.abs(pc.f1 - pc.f0);
        const len = g.eLen[pc.e] * frac;
        const time = this.edgeTime(pc.e, mode) * frac;
        if (len < 0.01) return;
        const nameId = g.eName[pc.e], f = g.eFlags[pc.e];
        const ferry = !!(f & this.FERRY), rb = !!(f & this.ROUNDABOUT);
        const inB = bearing(pts[0], pts[Math.min(1, pts.length - 1)]);
        const outB = bearing(pts[Math.max(0, pts.length - 2)], pts[pts.length - 1]);
        const same = cur && cur.nameId === nameId && cur.ferry === ferry && cur.rb === rb && (rb || Math.abs(turnAngle(prevBearing, inB)) < 40);
        if (!same) {
          if (cur) steps.push(finish(cur));
          let text;
          const onto = g.names[nameId] ? ` onto ${g.names[nameId]}` : '';
          if (!cur) text = `Head ${compass(inB)}${g.names[nameId] ? ` on ${g.names[nameId]}` : ''}`;
          else if (ferry) text = `Take the ${g.names[nameId] && g.names[nameId] !== 'Ferry' ? `${g.names[nameId]} ferry` : 'ferry'}`;
          else if (rb && !cur.rb) text = 'At the roundabout';
          else if (cur.rb && !rb) text = `Exit the roundabout${onto}`;
          else if (!g.names[nameId] && /_link$/.test(g.classes[g.eCls[pc.e]])) {
            const ang = turnAngle(prevBearing, inB);
            text = Math.abs(ang) < 20 ? 'Take the slip road' : `${turnWords(ang)} onto the slip road`;
          } else text = `${turnWords(turnAngle(prevBearing, inB))}${onto}`;
          cur = { text, nameId, ferry, rb, dist: 0, time: 0, location: pts[0] };
        }
        cur.dist += len;
        cur.time += time;
        prevBearing = outB;
        legDist += len;
        legTime += time;
        for (const p of pts) {
          const last = coords[coords.length - 1];
          if (!last || last[0] !== p[0] || last[1] !== p[1]) coords.push(p);
        }
      });
      if (cur) steps.push(finish(cur));
      this.tidySteps(steps, legStart);
      steps.push({ text: li === legs.length - 1 ? 'Arrive at your destination' : `Arrive at stop ${li + 2}`, distance: 0, duration: 0, location: snaps[li + 1].point.map((v) => +v.toFixed(6)), arrive: true });
      legSummaries.push({ distance: legDist, duration: legTime });
      totalDist += legDist;
      totalTime += legTime;
    });
    return {
      mode,
      distance: totalDist,
      duration: totalTime,
      legs: legSummaries,
      coordinates: coords.map(([x, y]) => [+x.toFixed(6), +y.toFixed(6)]),
      steps: steps.map(({ nameId, roundabouts, ...st }) => st),
      snapped: snaps.map((s) => s.point.map((v) => +v.toFixed(6))),
    };
  }
}

function finish(s) {
  return { text: s.text, distance: s.dist, duration: s.time, location: s.location.map((v) => +v.toFixed(6)), nameId: s.nameId };
}

function haversine([lon1, lat1], [lon2, lat2]) {
  const a = Math.sin(((lat2 - lat1) * RAD) / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(((lon2 - lon1) * RAD) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
function bearing([lon1, lat1], [lon2, lat2]) {
  const y = Math.sin((lon2 - lon1) * RAD) * Math.cos(lat2 * RAD);
  const x = Math.cos(lat1 * RAD) * Math.sin(lat2 * RAD) - Math.sin(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.cos((lon2 - lon1) * RAD);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}
const turnAngle = (a, b) => (a === null ? 0 : ((b - a + 540) % 360) - 180);
function turnWords(d) {
  const side = d < 0 ? 'left' : 'right';
  const a = Math.abs(d);
  if (a < 20) return 'Continue';
  if (a < 55) return `Bear ${side}`;
  if (a < 135) return `Turn ${side}`;
  if (a < 170) return `Turn sharp ${side}`;
  return 'Make a U-turn';
}
const compass = (b) => ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(b / 45) % 8];
