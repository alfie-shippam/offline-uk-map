// The printable grab sheet. Opened from Directions; the trip is in the address after "#".
import * as maplibregl from '/vendor/maplibre-gl/maplibre-gl.mjs';
import { gridRef, toOSGB, inGB } from './osgrid.js';
import { plusCode } from './plus-code.js';
import { buildStyle } from './map-style.js';
import { CATEGORIES } from './resources.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const RAD = Math.PI / 180;
const MODE = { car: 'Driving', bike: 'Cycling', foot: 'Walking' };
const letter = (i) => String.fromCharCode(65 + i);

// ---------- formatting ----------
const km = (m) => (m < 995 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 99500 ? 1 : 0)} km`);
const miles = (m) => { const mi = m / 1609.344; return mi < 0.2 ? `${Math.round((m * 1.0936) / 10) * 10} yd` : `${mi.toFixed(mi < 100 ? 1 : 0)} mi`; };
const both = (m) => `${km(m)} (${miles(m)})`;
const duration = (s) => { const m = Math.max(1, Math.round(s / 60)), h = Math.floor(m / 60); return h ? `${h} h ${m % 60} min` : `${m} min`; };
const day = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const where = ([lon, lat]) => (inGB(lat, lon) ? gridRef(lat, lon, 8) : `${lat.toFixed(4)}, ${lon.toFixed(4)}`);

/** Straight line between two points: metres, and bearing from grid north (true north outside the OS grid). */
function straight([lon1, lat1], [lon2, lat2]) {
  let x, y;
  if (inGB(lat1, lon1) && inGB(lat2, lon2)) {
    const a = toOSGB(lat1, lon1), b = toOSGB(lat2, lon2);
    x = b.easting - a.easting; y = b.northing - a.northing;
    return { metres: Math.hypot(x, y), bearing: (Math.atan2(x, y) / RAD + 360) % 360 };
  }
  const dLon = (lon2 - lon1) * RAD, p1 = lat1 * RAD, p2 = lat2 * RAD;
  y = Math.sin(dLon) * Math.cos(p2);
  x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dLon);
  const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dLon / 2) ** 2;
  return { metres: 2 * 6371008.8 * Math.asin(Math.sqrt(h)), bearing: (Math.atan2(y, x) / RAD + 360) % 360 };
}
const bearingText = (b) => `${String(Math.round(b) % 360).padStart(3, '0')}° ${['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(b / 45) % 8]}`;

// ---------- tables ----------
const unit = (mode) => (mode === 'car' ? miles : km);

function stepsTable(route, prefix = '') {
  const u = unit(route.mode);
  let total = 0;
  const rows = route.steps.map((st, i) => {
    const next = route.steps[i + 1];
    const s = next && !st.arrive ? straight(st.location, next.location) : null;
    const row = `<tr${st.arrive ? ' class="arrive"' : ''}>
      <td class="num">${prefix}${i + 1}</td><td>${esc(st.text.replace(/^Arrive at stop (\d+)$/, (_, n) => `Arrive at stop ${letter(n - 1)}`))}</td><td class="num ref">${esc(where(st.location))}</td>
      <td class="num">${s && s.metres >= 15 ? bearingText(s.bearing) : ''}</td>
      <td class="num">${st.distance ? u(st.distance) : ''}</td><td class="num">${total ? u(total) : ''}</td></tr>`;
    total += st.distance;
    return row;
  });
  return `<table><thead><tr><th>No.</th><th>At this point</th><th>Position</th><th>Bearing to<br>next point</th><th>Go for</th><th>Travelled<br>so far</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

/** Every listed place with its code on the map, e.g. W1. */
const codedPlaces = (places) => (places || []).flatMap(({ id, places: list }) => {
  const c = CATEGORIES.find((x) => x.id === id);
  return list.map((p, i) => ({ ...p, category: c.label, code: `${c.letter}${i + 1}` }));
});

function placesTable(list, mode) {
  const u = unit(mode);
  return `<table><thead><tr><th>Map</th><th>Type</th><th>Place</th><th>Position</th><th>Plus Code</th><th>After</th><th>Off route</th></tr></thead><tbody>${list.map((p) => `<tr>
    <td class="num">${p.code}</td><td>${p.category}</td><td>${esc(p.name)}${p.name !== p.kind ? ` (${esc(p.kind.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase()))})` : ''}</td>
    <td class="num ref">${esc(where([p.lon, p.lat]))}</td><td class="num">${plusCode(p.lat, p.lon)}</td><td class="num">${u(p.along)}</td><td class="num">${u(Math.max(10, p.off))}</td></tr>`).join('')}</tbody></table>`;
}

// ---------- map picture ----------
const line = (coordinates) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates }, properties: {} });
const point = (coordinates, text) => ({ type: 'Feature', geometry: { type: 'Point', coordinates }, properties: { text } });

async function drawMap(data, stops, places) {
  const WIDTH = 700;
  const bounds = new maplibregl.LngLatBounds();
  for (const r of [data.main, data.backup]) r?.coordinates.forEach((c) => bounds.extend(c));
  const [[w, s], [e, n]] = bounds.toArray();
  const ratio = (n - s) / Math.max(1e-9, (e - w) * Math.cos(((n + s) / 2) * RAD));
  const height = Math.round(WIDTH * Math.min(0.85, Math.max(0.5, ratio)));
  const box = document.createElement('div');
  box.className = 'offscreen';
  box.style.cssText = `width:${WIDTH}px;height:${height}px`;
  document.body.append(box);
  const protocol = new window.pmtiles.Protocol({ metadata: true });
  maplibregl.addProtocol('pmtiles', protocol.tile);
  const map = new maplibregl.Map({
    container: box, style: buildStyle('white'), bounds, fitBoundsOptions: { padding: 45, maxZoom: 16 },
    interactive: false, attributionControl: false, fadeDuration: 0, pixelRatio: 3, canvasContextAttributes: { preserveDrawingBuffer: true },
  });
  try {
    await new Promise((resolve, reject) => {
      // Browsers pause drawing in background tabs, so only count the time this tab is showing.
      let waited = 0;
      const timer = setInterval(() => {
        if (document.visibilityState === 'visible' && ++waited >= 30) { clearInterval(timer); reject(new Error('The map took too long to draw')); }
      }, 1000);
      map.once('load', () => {
        const src = (id, features) => map.addSource(id, { type: 'geojson', data: { type: 'FeatureCollection', features } });
        src('backup', data.backup ? [line(data.backup.coordinates)] : []);
        src('main', [line(data.main.coordinates)]);
        src('steps', data.main.steps.filter((x) => !x.arrive).map((x) => point(x.location, String(data.main.steps.indexOf(x) + 1))));
        src('places', places.map((p) => point([p.lon, p.lat], p.code)));
        src('stops', stops.map((x, i) => point(x.ll, letter(i))));
        const round = { 'line-join': 'round', 'line-cap': 'butt' };
        map.addLayer({ id: 'backup', type: 'line', source: 'backup', layout: round, paint: { 'line-color': '#000', 'line-width': 2.5, 'line-dasharray': [2.5, 1.8] } });
        map.addLayer({ id: 'main-edge', type: 'line', source: 'main', layout: round, paint: { 'line-color': '#fff', 'line-width': 8 } });
        map.addLayer({ id: 'main', type: 'line', source: 'main', layout: round, paint: { 'line-color': '#000', 'line-width': 4.5 } });
        map.addLayer({ id: 'steps-dot', type: 'circle', source: 'steps', paint: { 'circle-radius': 2.2, 'circle-color': '#fff', 'circle-stroke-color': '#000', 'circle-stroke-width': 1 } });
        // Drawn first = placed last: stops always show, then step numbers, then places where there is room.
        const text = (id, size, extra = {}, paint = {}) => map.addLayer({ id: `${id}-text`, type: 'symbol', source: id,
          layout: { 'text-field': ['get', 'text'], 'text-font': ['Noto Sans Medium'], 'text-size': size, 'text-padding': 1, 'text-variable-anchor': ['bottom', 'top', 'left', 'right'], 'text-radial-offset': 0.5, ...extra },
          paint: { 'text-color': '#000', 'text-halo-color': '#fff', 'text-halo-width': 2, ...paint } });
        map.addLayer({ id: 'places-dot', type: 'circle', source: 'places', paint: { 'circle-radius': 2.5, 'circle-color': '#000', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1 } });
        text('places', 10);
        text('steps', 11);
        map.addLayer({ id: 'stops-dot', type: 'circle', source: 'stops', paint: { 'circle-radius': 9, 'circle-color': '#000', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
        map.addLayer({ id: 'stops-text', type: 'symbol', source: 'stops', layout: { 'text-field': ['get', 'text'], 'text-font': ['Noto Sans Medium'], 'text-size': 12, 'text-allow-overlap': true }, paint: { 'text-color': '#fff' } });
        map.once('idle', () => { clearInterval(timer); resolve(); });
      });
    });
    const perPx = (78271.517 * Math.cos(map.getCenter().lat * RAD)) / 2 ** map.getZoom();
    const nice = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000].filter((m) => m / perPx <= WIDTH / 4).pop() || 50;
    return `<div class="map"><img alt="Map of the route" src="${map.getCanvas().toDataURL('image/png')}">
      <div class="north">↑ N</div><div class="scale" style="width:${((nice / perPx / WIDTH) * 100).toFixed(2)}%">${nice < 1000 ? `${nice} m` : `${nice / 1000} km`}</div></div>`;
  } finally { map.remove(); box.remove(); }
}

// ---------- put it together ----------
function readTrip() {
  const t = JSON.parse(decodeURIComponent(location.hash.slice(1)));
  const ok = MODE[t.mode] && Array.isArray(t.stops) && t.stops.length > 1 && t.stops.every((s) => Array.isArray(s.ll) && s.ll.length === 2 && s.ll.every(Number.isFinite));
  if (!ok) throw new Error();
  return t;
}

function render({ mode, stops }, data, places, mapHtml) {
  const { main, backup } = data, direct = straight(stops[0].ll, stops[stops.length - 1].ll);
  const gb = main.steps.every((s) => inGB(s.location[1], s.location[0]));
  const extra = backup && Math.round((backup.duration - main.duration) / 60);
  document.title = `Grab sheet: ${stops[0].label} to ${stops[stops.length - 1].label}`;
  $('sheet').innerHTML = `
    <h1>${esc(stops.map((s) => s.label).join(' → '))}</h1>
    <p><strong>${MODE[mode]}: ${both(main.distance)}, about ${duration(main.duration)}.</strong>
      Straight line from ${letter(0)} to ${letter(stops.length - 1)}: ${both(direct.metres)}${direct.metres >= 15 ? ` on bearing ${bearingText(direct.bearing)}` : ''}.</p>
    <table class="stops"><tbody>${stops.map((s, i) => `<tr><td><strong>${letter(i)}</strong></td><td>${esc(s.label)}</td><td class="num ref">${esc(where(s.ll))}</td><td class="num">Plus Code ${plusCode(s.ll[1], s.ll[0])}</td></tr>`).join('')}</tbody></table>
    ${mapHtml}
    ${mapHtml && `<p class="note">Solid line: main route, numbered as below. ${backup ? 'Dashed line: backup route. ' : ''}${places.length ? 'Codes such as W1 are in the list of places. ' : ''}Numbers and codes are left out where the map is too crowded.</p>`}
    <h2>Main route</h2>
    ${stepsTable(main)}
    <p class="note">${gb
    ? 'Positions are OS grid references (within 10 m). Bearings are straight lines from one point to the next, measured from grid north, not the direction the road sets off in. A compass points slightly to one side of grid north; an OS map of the area gives the current difference.'
    : 'Positions are OS grid references, or latitude and longitude outside Great Britain. Bearings are straight lines from one point to the next, from grid north, or from true north outside Great Britain. They are not the direction the road sets off in, and a compass points slightly to one side.'}</p>
    <h2>Backup route</h2>
    ${backup ? `<p>${both(backup.distance)}, about ${duration(backup.duration)}${extra > 0 ? ` (${duration(extra * 60)} longer)` : ''}. ${backup.shared < 0.01 ? 'Shares almost none of the main route.' : `About ${Math.round(backup.shared * 100)}% follows the main route, where there was no good way round.`}</p>${stepsTable(backup, 'B')}`
    : '<p>No useful alternative: almost any other way follows the same roads.</p>'}
    <h2>Key places along the main route</h2>
    ${data.places ? (places.length ? placesTable(places, mode) : '<p>None found close to the route.</p>') : '<p>Not available: run setup-data with --only=resources (no internet needed).</p>'}
    <p class="note">“After” is the distance along the main route; “Off route” is a straight line. Places may have closed or moved, and springs are untreated.</p>
    <p class="note">Plus Codes mark a spot about 14 m by 8 m. Type one into this map, or Google Maps, to find it.</p>
    <p class="note">Printed ${day(Date.now())}. Road data from ${day(data.dataDate)}. Times assume typical speeds${mode === 'car' ? ' and no traffic' : ''}. © OpenStreetMap contributors.</p>`;
}

async function start() {
  let trip;
  try { trip = readTrip(); } catch { $('state').textContent = 'Open this page from Directions, with the “Grab sheet” button.'; return; }
  const url = `/api/sheet?mode=${trip.mode}&points=${trip.stops.map((s) => s.ll.map((v) => v.toFixed(6)).join(',')).join(';')}`;
  let data;
  try {
    const res = await fetch(url);
    data = await res.json();
    if (!res.ok) throw new Error(data.error);
  } catch (err) {
    $('state').textContent = err instanceof TypeError ? 'Could not reach the map server — is it still running?' : err.message;
    return;
  }
  const places = codedPlaces(data.places);
  $('state').textContent = 'Drawing the map… keep this tab showing.';
  let mapHtml, note = 'Ready. To keep a copy on your phone, choose “Save as PDF” as the printer.';
  try { mapHtml = await drawMap(data, trip.stops, places); }
  catch (err) { mapHtml = ''; note = `Ready, but without the map picture: ${err.message}.`; }
  render(trip, data, places, mapHtml);
  $('state').textContent = note;
  $('print').disabled = false;
}
$('print').addEventListener('click', () => window.print());
addEventListener('hashchange', () => location.reload());
start();
