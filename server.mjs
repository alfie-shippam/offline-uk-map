// Local web server for the offline UK map. No internet needed at runtime.
//   npm start            -> http://localhost:8765  (this computer only)
//   npm start -- --lan   -> also reachable from phones/tablets on your Wi-Fi
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { ROOT, DATA_DIR, MAP_FILE, SEARCH_DB, RESOURCES_DB, ASSETS_DIR, ROUTING_DIR, PORT } from './config.mjs';
import { parseGridRef, gridRef, inGB } from './public/osgrid.js';
import { readPlusCode, parsePlusCode, completePlusCode } from './public/plus-code.js';
import { CATEGORIES } from './public/resources.js';
import { SIGHTS, DISTANCES, RADII } from './public/sights.js';
import { ResourceIndex } from './resource-index.mjs';

const LAN = process.argv.includes('--lan');
const OPEN = process.argv.includes('--open');
const HOST = LAN ? '0.0.0.0' : '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.pbf': 'application/x-protobuf', '.pmtiles': 'application/octet-stream', '.webmanifest': 'application/manifest+json',
  '.map': 'application/json', '.ico': 'image/x-icon',
};

// URL prefix -> folder on disk.
const MOUNTS = [
  ['/vendor/maplibre-gl/', path.join(ROOT, 'node_modules/maplibre-gl/dist')],
  ['/vendor/pmtiles/', path.join(ROOT, 'node_modules/pmtiles/dist')],
  ['/vendor/basemaps/', path.join(ROOT, 'node_modules/@protomaps/basemaps/dist')],
  ['/assets/', ASSETS_DIR],
  ['/', path.join(ROOT, 'public')],
];

// ---------- search ----------
let db = null;
const stmts = {};
function openDb() {
  if (db || !fs.existsSync(SEARCH_DB)) return db;
  db = new DatabaseSync(SEARCH_DB, { readOnly: true });
  stmts.places = db.prepare(`
    SELECT p.id, p.name, p.kind, p.region, p.lat, p.lon, p.rank FROM places_fts f JOIN places p ON p.id = f.rowid
    WHERE places_fts MATCH ?
    ORDER BY (lower(p.name) = ?) DESC, (lower(p.name) LIKE ? || '%') DESC, p.rank DESC LIMIT ?`);
  stmts.postcodes = db.prepare('SELECT pc, place, region, lat, lon FROM postcodes WHERE key >= ? AND key < ? ORDER BY key LIMIT ?');
  stmts.outcode = db.prepare('SELECT key, place, region, lat, lon FROM outcodes WHERE key = ?');
  return db;
}

const nextKey = (s) => s.slice(0, -1) + String.fromCharCode(s.charCodeAt(s.length - 1) + 1);

const km = (lat1, lon1, lat2, lon2) => {
  const r = Math.PI / 180, x = (lon2 - lon1) * r * Math.cos(((lat1 + lat2) / 2) * r), y = (lat2 - lat1) * r;
  return Math.sqrt(x * x + y * y) * 6371;
};

/** Plus Codes: "9C3W9QCJ+2V", or short with a place ("9QCJ+2V Reading") or near the map view. */
function searchPlusCode({ code, short, place }, near) {
  let from = null;
  if (short) {
    if (place) {
      // Google Maps adds the country: "9QCJ+2V Reading, UK".
      from = search(place, near)[0] || search(place.split(',')[0], near)[0];
      if (!from) return [];
    } else if (near) from = { lat: near[0], lon: near[1] };
    code = from && completePlusCode(code, from.lat, from.lon);
  }
  const at = code && parsePlusCode(code);
  if (!at || at.lat < 47.5 || at.lat > 62.5 || at.lon < -14 || at.lon > 7) return []; // off this map
  const ref = inGB(at.lat, at.lon) ? gridRef(at.lat, at.lon, 8) : `${at.lat.toFixed(5)}, ${at.lon.toFixed(5)}`;
  const suffix = !short ? '' : ` · closest to ${place ? [from.name, from.region].filter(Boolean).join(', ') : 'the middle of the map'}`;
  return [{ name: code, kind: 'Plus Code', region: ref + suffix, lat: at.lat, lon: at.lon, zoom: at.length >= 10 ? 17 : at.length === 8 ? 15 : at.length === 6 ? 11 : 7 }];
}

function search(q, near) {
  q = q.trim();
  if (!q) return [];
  const plus = readPlusCode(q);
  if (plus) return searchPlusCode(plus, near);
  const out = [];

  // Coordinates: "51.5, -0.12"
  const ll = q.match(/^(-?\d{1,2}(?:\.\d+)?)\s*[,\s]\s*(-?\d{1,3}(?:\.\d+)?)$/);
  if (ll) {
    const lat = +ll[1], lon = +ll[2];
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) out.push({ name: `${lat}, ${lon}`, kind: 'Coordinates', region: gridRef(lat, lon, 8) || '', lat, lon, zoom: 15 });
  }

  // OS grid reference: "SU 37 15", "NN166712"
  const g = parseGridRef(q);
  if (g) {
    const digits = q.replace(/[^0-9]/g, '').length;
    out.push({ name: q.toUpperCase(), kind: 'OS grid reference', region: `${g[0].toFixed(5)}, ${g[1].toFixed(5)}`, lat: g[0], lon: g[1], zoom: [10, 11, 13, 15, 16, 17][digits / 2] });
  }

  if (!openDb()) return out;

  // Postcodes: "SW1A 1AA", "SW1A1AA", "SW1A", "M1 1"
  let key = q.toUpperCase().replace(/\s+/g, ' ');
  const full = key.match(/^([A-Z]{1,2}\d[A-Z\d]?)(\d[A-Z]{2})$/);
  if (full) key = `${full[1]} ${full[2]}`;
  if (/^[A-Z]{1,2}\d/.test(key) && key.length <= 8) {
    const oc = stmts.outcode.get(key);
    if (oc) {
      out.push({ name: oc.key, kind: 'Postcode district', region: [oc.place, oc.region].filter(Boolean).join(', '), lat: oc.lat, lon: oc.lon, zoom: 13 });
      key += ' '; // list postcodes inside this district, not neighbouring ones (M1 vs M11)
    }
    for (const r of stmts.postcodes.all(key, nextKey(key), 8)) {
      out.push({ name: r.pc, kind: 'Postcode', region: [r.place, r.region].filter(Boolean).join(', '), lat: r.lat, lon: r.lon, zoom: 16 });
    }
  }

  // Place names (prefix match on every word).
  const words = q.toLowerCase().match(/[\p{L}\p{N}]+/gu);
  if (words && !ll) {
    const match = words.map((w) => `"${w}"*`).join(' AND ');
    const lower = q.toLowerCase();
    try {
      // Fetch a wider set, then favour exact names and places near the current map view.
      const rows = stmts.places.all(match, lower, lower, 60);
      const score = (r) => {
        let sc = r.rank;
        if (r.name.toLowerCase() === lower) sc += 1000;
        else if (r.name.toLowerCase().startsWith(lower)) sc += 500;
        if (near) {
          const d = km(near[0], near[1], r.lat, r.lon);
          sc += d < 25 ? 60 : d < 80 ? 25 : d < 200 ? 5 : 0;
        }
        return sc;
      };
      rows.sort((a, b) => score(b) - score(a));
      for (const { rank, ...r } of rows.slice(0, 12)) {
        const zoom = /City/.test(r.kind) ? 11 : /Town|County|Country|Region/.test(r.kind) ? 12 : 14;
        out.push({ ...r, zoom });
      }
    } catch { /* malformed FTS query — ignore */ }
  }
  return out.slice(0, 15);
}

// ---------- routing (runs in a worker thread) ----------
const routing = { state: 'missing', worker: null, pending: new Map(), nextId: 1, error: null };
function startRouting() {
  if (!fs.existsSync(path.join(ROUTING_DIR, 'graph.bin'))) return;
  routing.state = 'loading';
  const w = new Worker(new URL('./router-worker.mjs', import.meta.url), { workerData: { dir: ROUTING_DIR, resourcesDb: RESOURCES_DB, mapFile: MAP_FILE } });
  routing.worker = w;
  w.on('message', (msg) => {
    if ('ready' in msg) {
      routing.state = msg.ready ? 'ready' : 'error';
      routing.error = msg.error || null;
      console.log(msg.ready ? `  Routing ready (loaded in ${(msg.ms / 1000).toFixed(1)}s)` : `  ! Routing failed to load: ${msg.error}`);
      return;
    }
    const p = routing.pending.get(msg.id);
    if (!p) return;
    routing.pending.delete(msg.id);
    if (msg.error) p.reject(Object.assign(new Error(msg.error), { status: msg.status }));
    else p.resolve(msg.result);
  });
  w.on('error', (err) => { routing.state = 'error'; routing.error = err.message; console.log(`  ! Routing error: ${err.message}`); });
}
/** Run a task ("route" or "reach") in the routing worker. */
function inWorker(task, args) {
  return new Promise((resolve, reject) => {
    const id = routing.nextId++;
    routing.pending.set(id, { resolve, reject });
    routing.worker.postMessage({ id, task, args });
  });
}

/** Answers with the reason and returns false if routing can't be used right now. */
function routingReady(res) {
  if (routing.state === 'ready') return true;
  const msg = { missing: 'Routing data not downloaded yet — run setup-data while online.', loading: 'Routing is still loading, try again in a moment.', error: `Routing failed to load: ${routing.error}` }[routing.state];
  json(res, 503, { error: msg, state: routing.state });
  return false;
}

/** task "route": one route. task "sheet": the same plus a backup route and places on the way, for printing. */
async function handleRoute(url, res, task = 'route') {
  if (!routingReady(res)) return;
  const mode = url.searchParams.get('mode') || 'car';
  const points = (url.searchParams.get('points') || '').split(';').map((p) => p.split(',').map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite));
  if (points.length < 2) return json(res, 400, { error: 'Need at least two points' });
  if (points.length > 25) return json(res, 400, { error: 'Up to 25 stops' });
  try { json(res, 200, await inWorker(task, { points, mode })); }
  catch (err) { json(res, err.status || 500, { error: err.message }); }
}

// ---------- what can I get to? ----------
const REACH_MINUTES = [15, 30, 60, 120];
async function handleReach(url, res) {
  if (!routingReady(res)) return;
  const [lon, lat] = (url.searchParams.get('point') || '').split(',').map(Number);
  const mode = url.searchParams.get('mode') || 'foot', max = Number(url.searchParams.get('minutes'));
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return json(res, 400, { error: 'Need a starting point' });
  if (!['car', 'bike', 'foot'].includes(mode)) return json(res, 400, { error: 'Unknown travel mode' });
  if (!REACH_MINUTES.includes(max)) return json(res, 400, { error: `Time limit must be one of ${REACH_MINUTES.join(', ')} minutes` });
  // Shade the chosen limit plus up to two shorter ones inside it.
  const minutes = REACH_MINUTES.filter((m) => m <= max).slice(-3);
  try { json(res, 200, await inWorker('reach', { lon, lat, mode, minutes })); }
  catch (err) { json(res, err.status || 500, { error: err.message }); }
}

// ---------- where am I? ----------
async function handleLocate(url, res) {
  if (!routingReady(res)) return; // runs in the same worker
  const [lon, lat] = (url.searchParams.get('point') || '').split(',').map(Number), radius = Number(url.searchParams.get('radius'));
  let clues;
  try { clues = JSON.parse(url.searchParams.get('clues')); } catch { /* reported below */ }
  const ok = (c) => c && DISTANCES.some(([id]) => id === c.distance)
    && (typeof c.name === 'string' ? /[\p{L}\p{N}]/u.test(c.name) && c.name.length <= 80 : SIGHTS.some((s) => s.id === c.sight));
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 80 || !RADII.includes(radius)) return json(res, 400, { error: 'Need an area to search' });
  if (!Array.isArray(clues) || !clues.length || clues.length > 12 || !clues.every(ok)) return json(res, 400, { error: 'Need 1 to 12 things you can see' });
  try { json(res, 200, await inWorker('locate', { lon, lat, radius, clues })); }
  catch (err) { json(res, 500, { error: err.message }); }
}

// ---------- resources in view ----------
const RESOURCE_LIMIT = 1500; // per category; beyond this the page asks the user to zoom in
let resourceIndex = null;
function handleResources(url, res) {
  resourceIndex ??= ResourceIndex.open(RESOURCES_DB);
  if (!resourceIndex) return json(res, 503, { error: 'Resource index not built yet — run setup-data --only=resources (no internet needed).' });
  const box = (url.searchParams.get('bbox') || '').split(',').map(Number);
  if (box.length !== 4 || !box.every(Number.isFinite)) return json(res, 400, { error: 'Need bbox=west,south,east,north' });
  const wanted = (url.searchParams.get('cats') || '').split(',');
  const items = [], tooMany = [];
  for (const { id } of CATEGORIES) {
    if (!wanted.includes(id)) continue;
    const rows = resourceIndex.inBox(id, box, RESOURCE_LIMIT + 1);
    if (rows.length > RESOURCE_LIMIT) tooMany.push(id); else items.push(...rows);
  }
  json(res, 200, { items, tooMany });
}

// ---------- static files with HTTP Range support (needed for .pmtiles) ----------
function serveFile(req, res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      // Missing glyph range -> empty PBF so labels in other ranges still draw.
      if (file.endsWith('.pbf')) { res.writeHead(200, { 'Content-Type': MIME['.pbf'], 'Content-Length': 0 }); return res.end(); }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    const headers = {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Cache-Control': file.startsWith(path.join(ROOT, 'public')) ? 'no-cache' : 'public, max-age=86400',
      ETag: `"${st.size}-${st.mtimeMs}"`,
    };
    const range = req.headers.range && req.headers.range.match(/^bytes=(\d*)-(\d*)$/);
    if (range) {
      let start = range[1] === '' ? st.size - Number(range[2]) : Number(range[1]);
      let end = range[1] === '' || range[2] === '' ? st.size - 1 : Number(range[2]);
      end = Math.min(end, st.size - 1);
      if (start > end || start < 0) {
        res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
        return res.end();
      }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let p;
  try { p = decodeURIComponent(url.pathname); } catch { return json(res, 400, { error: 'bad path' }); }

  if (p === '/api/search') {
    const near = [url.searchParams.get('lat'), url.searchParams.get('lon')].map(Number);
    try { return json(res, 200, search(url.searchParams.get('q') || '', near.every(Number.isFinite) && near[0] ? near : null)); }
    catch (err) { return json(res, 500, { error: err.message }); }
  }
  if (p === '/api/route') return handleRoute(url, res);
  if (p === '/api/sheet') return handleRoute(url, res, 'sheet');
  if (p === '/api/reach') return handleReach(url, res);
  if (p === '/api/locate') return handleLocate(url, res);
  if (p === '/api/resources') {
    try { return handleResources(url, res); }
    catch (err) { return json(res, 500, { error: err.message }); }
  }
  if (p === '/api/status') {
    const map = fs.existsSync(MAP_FILE) ? fs.statSync(MAP_FILE).size : 0;
    return json(res, 200, {
      map: map > 0, mapBytes: map,
      search: fs.existsSync(SEARCH_DB),
      assets: fs.existsSync(path.join(ASSETS_DIR, 'sprites', 'light.json')),
      routing: routing.state,
      resources: fs.existsSync(RESOURCES_DB),
      dataDir: DATA_DIR,
    });
  }
  if (p === '/data/uk.pmtiles') return serveFile(req, res, MAP_FILE);

  for (const [prefix, dir] of MOUNTS) {
    if (!p.startsWith(prefix)) continue;
    let rel = p.slice(prefix.length) || 'index.html';
    const file = path.resolve(dir, rel);
    if (!file.startsWith(path.resolve(dir) + path.sep)) break; // path traversal guard
    return serveFile(req, res, file);
  }
  res.writeHead(404);
  res.end('Not found');
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`Port ${PORT} is already in use — the map is probably already running: http://localhost:${PORT}`);
    process.exit(0);
  }
  throw err;
});

startRouting();
server.listen(PORT, HOST, async () => {
  const url = `http://localhost:${PORT}`;
  console.log(`Offline UK Map running at ${url}`);
  if (!fs.existsSync(MAP_FILE)) console.log('  ! Map data not downloaded yet — run:  npm run setup-data   (needs internet, once)');
  if (!fs.existsSync(SEARCH_DB)) console.log('  ! Search data missing — run:  npm run setup-data -- --only=search');
  if (routing.state === 'missing') console.log('  ! Routing data missing — run:  npm run setup-data -- --only=routing');
  if (fs.existsSync(MAP_FILE) && !fs.existsSync(RESOURCES_DB)) console.log('  ! Resource index missing — run:  npm run setup-data -- --only=resources   (no internet needed)');
  if (LAN) {
    const os = await import('node:os');
    for (const addrs of Object.values(os.networkInterfaces())) {
      for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal) console.log(`  On your local network: http://${a.address}:${PORT}`);
    }
  }
  console.log('Press Ctrl+C to stop.');
  if (OPEN) {
    const { exec } = await import('node:child_process');
    const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open ${url}` : `xdg-open ${url}`;
    exec(cmd);
  }
});
