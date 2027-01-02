import * as maplibregl from '/vendor/maplibre-gl/maplibre-gl.mjs';
import { gridRef, inGB } from './osgrid.js';
import { plusCode } from './plus-code.js';
import { buildStyle } from './map-style.js';
import { parseRouteQuery } from './route-query.js';
import { CATEGORIES } from './resources.js';
import { createLocate } from './locate.js';

const { pmtiles } = window;
const $ = (id) => document.getElementById(id);
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(`ukmap.${k}`)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem(`ukmap.${k}`, JSON.stringify(v)),
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const UK_BOUNDS = [[-14, 47.5], [7, 62.5]];
const DEFAULT_VIEW = { center: [-3.2, 54.7], zoom: 5 };
const DARK = new Set(['dark', 'black']);

// ---------- helpers ----------
let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied'); }
  catch { toast(text); }
}

const osRef = (lat, lon, digits = 10) => (inGB(lat, lon) ? gridRef(lat, lon, digits) : null);
const fmtLL = (lat, lon, dp = 5) => `${lat.toFixed(dp)}, ${lon.toFixed(dp)}`;

function haversine([lon1, lat1], [lon2, lat2]) {
  const R = 6371008.8, r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
const fmtMetric = (m) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 2 : 1)} km`);
const fmtImperial = (m) => { const mi = m / 1609.344; return mi < 0.2 ? `${Math.round(m * 1.0936)} yd` : `${mi.toFixed(mi < 10 ? 2 : 1)} mi`; };

// ---------- startup ----------
const status = await fetch('/api/status').then((r) => r.json()).catch(() => ({}));
if (!status.map || !status.assets) {
  $('setup').hidden = false;
  if (status.map && !status.assets) $('setup-msg').textContent = 'The map fonts and icons haven’t been downloaded yet.';
}

const protocol = new pmtiles.Protocol({ metadata: true });
maplibregl.addProtocol('pmtiles', protocol.tile);

let flavor = store.get('flavor', 'light');
function applyTheme() {
  document.documentElement.dataset.theme = DARK.has(flavor) ? 'dark' : 'light';
  document.querySelectorAll('#style-menu [data-flavor]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.flavor === flavor)));
}
applyTheme();

const saved = store.get('view', null);
const map = new maplibregl.Map({
  container: 'map',
  style: buildStyle(flavor),
  center: saved?.center ?? DEFAULT_VIEW.center,
  zoom: saved?.zoom ?? DEFAULT_VIEW.zoom,
  bearing: saved?.bearing ?? 0,
  pitch: saved?.pitch ?? 0,
  maxBounds: UK_BOUNDS,
  minZoom: 4,
  maxZoom: 19,
  hash: true,
  attributionControl: { compact: true },
});
window.map = map; // handy for debugging in the console

map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
const geolocate = new maplibregl.GeolocateControl({
  positionOptions: { enableHighAccuracy: true, timeout: 20000 },
  trackUserLocation: true,
  showAccuracyCircle: true,
});
map.addControl(geolocate, 'top-right');
let myPosition = null; // last GPS fix, used for "from here" in typed routes
geolocate.on('geolocate', (p) => { myPosition = [p.coords.longitude, p.coords.latitude]; });
geolocate.on('error', (e) => {
  toast(e.code === 1 ? 'Location permission denied' : 'Location unavailable — this device needs GPS (Wi-Fi positioning needs internet)');
});
map.addControl(new maplibregl.ScaleControl({ unit: 'metric', maxWidth: 110 }), 'bottom-left');
map.addControl(new maplibregl.ScaleControl({ unit: 'imperial', maxWidth: 110 }), 'bottom-left');

map.on('moveend', () => {
  const c = map.getCenter();
  store.set('view', { center: [c.lng, c.lat], zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() });
});

// ---------- coordinates readout ----------
const touch = matchMedia('(pointer: coarse)').matches;
let readout = null;
function showCoords(lat, lon) {
  readout = { lat, lon };
  $('coords-ll').textContent = fmtLL(lat, lon);
  $('coords-grid').textContent = osRef(lat, lon, 8) || '';
  $('coords-zoom').textContent = `z${map.getZoom().toFixed(1)}`;
}
const showCentre = () => { const c = map.getCenter(); showCoords(c.lat, c.lng); };
map.on('load', showCentre);
map.on(touch ? 'move' : 'moveend', showCentre);
if (!touch) map.on('mousemove', (e) => showCoords(e.lngLat.lat, e.lngLat.lng));
$('coords').addEventListener('click', () => {
  if (!readout) return;
  const g = osRef(readout.lat, readout.lon, 10);
  copy(g ? `${g} (${fmtLL(readout.lat, readout.lon)})` : fmtLL(readout.lat, readout.lon));
});

// ---------- popups ----------
let popup = null;
function placePopup(lngLat, { title, kind, elevation } = {}) {
  const { lat, lng: lon } = lngLat;
  const g = osRef(lat, lon, 10), plus = plusCode(lat, lon);
  const el = document.createElement('div');
  el.className = 'pop';
  el.innerHTML = `
    <h3>${esc(title || 'Dropped pin')}</h3>
    ${kind ? `<div class="kind">${esc(kind)}</div>` : '<div class="kind"></div>'}
    <dl>
      <dt>Lat, lon</dt><dd>${fmtLL(lat, lon)}</dd>
      ${g ? `<dt>Grid ref</dt><dd>${g}</dd>` : ''}
      <dt>Plus Code</dt><dd>${plus}</dd>
      ${elevation != null ? `<dt>Height</dt><dd>${Math.round(elevation)} m (${Math.round(elevation * 3.28084)} ft)</dd>` : ''}
    </dl>
    <div class="row">
      <button class="btn small primary" data-act="to">Directions to here</button>
      <button class="btn small" data-act="from">From here</button>
      ${dir.open && dir.stops.every((s) => s.ll) ? '<button class="btn small" data-act="add">Add as stop</button>' : ''}
    </div>
    <div class="row" style="margin-top:6px">
      <button class="btn small" data-act="save">Save</button>
      <button class="btn small" data-act="copy">Copy</button>
      <button class="btn small" data-act="measure">Measure</button>
      <button class="btn small" data-act="reach">Reach from here</button>
    </div>`;
  el.querySelector('[data-act=save]').onclick = () => {
    const name = prompt('Name this place', title || g || fmtLL(lat, lon));
    if (name === null) return;
    addSaved({ name: name.trim() || 'Saved place', lat, lon });
    popup?.remove();
  };
  el.querySelector('[data-act=copy]').onclick = () => copy(`${g ? `${g} (${fmtLL(lat, lon)})` : fmtLL(lat, lon)}, Plus Code ${plus}`);
  el.querySelector('[data-act=measure]').onclick = () => { popup?.remove(); startMeasure(); addMeasurePoint([lon, lat]); };
  const stopLabel = placeLabel(lat, lon, title);
  el.querySelector('[data-act=reach]').onclick = () => { popup?.remove(); openReach({ label: stopLabel, ll: [lon, lat] }); };
  el.querySelector('[data-act=to]').onclick = () => { popup?.remove(); directionsAt([lon, lat], stopLabel, 'to'); };
  el.querySelector('[data-act=from]').onclick = () => { popup?.remove(); directionsAt([lon, lat], stopLabel, 'from'); };
  el.querySelector('[data-act=add]')?.addEventListener('click', () => { popup?.remove(); directionsAt([lon, lat], stopLabel, 'add'); });
  popup?.remove();
  popup = new maplibregl.Popup({ maxWidth: '320px', offset: 14 }).setLngLat(lngLat).setDOMContent(el).addTo(map);
  return popup;
}

const prettyKind = (k) => (k ? k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '');

map.on('click', (e) => {
  if (measuring) { addMeasurePoint([e.lngLat.lng, e.lngLat.lat]); return; }
  const nearby = map.queryRenderedFeatures([[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]]);
  const res = nearby.find((f) => f.source === 'resources')?.properties;
  const mark = nearby.find((f) => f.geometry.type === 'Point' && f.properties?.name && f.source === 'protomaps');
  // A landmark's own position is better than where the click landed.
  const ll = mark?.geometry.coordinates ?? [e.lngLat.lng, e.lngLat.lat];
  if (locate.click(ll, placeLabel(ll[1], ll[0], mark && (mark.properties['name:en'] || mark.properties.name)))) return;
  if (reachState.open && !reachState.ll) {
    setReachOrigin({ label: placeLabel(e.lngLat.lat, e.lngLat.lng, res?.name), ll: [e.lngLat.lng, e.lngLat.lat] });
    return;
  }
  if (res && !(dir.open && dir.stops.some((s) => !s.ll))) {
    placePopup({ lat: res.lat, lng: res.lon }, { title: res.name, kind: res.kind });
    return;
  }
  const feats = nearby.filter((f) => f.properties && (f.properties['name:en'] || f.properties.name));
  const rank = (f) => (f.sourceLayer === 'pois' ? 0 : f.sourceLayer === 'places' ? 1 : f.layer.type === 'symbol' ? 2 : 3);
  feats.sort((a, b) => rank(a) - rank(b));
  const f = feats[0];
  const p = f?.properties || {};
  if (dir.open && dir.stops.some((s) => !s.ll)) {
    directionsAt([e.lngLat.lng, e.lngLat.lat], placeLabel(e.lngLat.lat, e.lngLat.lng, p['name:en'] || p.name), 'next');
    return;
  }
  placePopup(e.lngLat, {
    title: p['name:en'] || p.name,
    kind: f ? prettyKind(p.kind_detail && p.kind_detail !== p.kind ? p.kind_detail : p.kind) : '',
    elevation: p.elevation ?? null,
  });
});

// ---------- style switcher ----------
$('btn-style').addEventListener('click', (e) => { e.stopPropagation(); $('style-menu').hidden = !$('style-menu').hidden; });
document.addEventListener('click', (e) => { if (!e.target.closest('#style-menu')) $('style-menu').hidden = true; });
$('style-menu').addEventListener('click', (e) => {
  const b = e.target.closest('[data-flavor]');
  if (!b) return;
  flavor = b.dataset.flavor;
  store.set('flavor', flavor);
  applyTheme();
  map.setStyle(buildStyle(flavor));
  $('style-menu').hidden = true;
});

// ---------- search (reusable autocomplete) ----------
const searchPlaces = (text, lat, lon) =>
  fetch(`/api/search?q=${encodeURIComponent(text)}&lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}`)
    .then((r) => r.json()).then((r) => (Array.isArray(r) ? r : [])).catch(() => []);

// extra(text) may return items shown above the search results; an item with .action runs that instead of onChoose.
function suggest(input, list, onChoose, { extra } = {}) {
  let items = [], active = -1, seq = 0, timer;
  const render = () => {
    list.innerHTML = '';
    if (!items.length) list.innerHTML = '<li class="empty">No matches</li>';
    items.forEach((r, i) => {
      const li = document.createElement('li');
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === active));
      if (r.route) li.className = r.action ? 'route-item' : 'route-item failed';
      li.innerHTML = `<span class="name">${esc(r.name)}</span><span class="meta"><span class="kind">${esc(r.kind)}</span>${r.region ? ` · ${esc(r.region)}` : ''}</span>`;
      li.addEventListener('mousedown', (e) => { e.preventDefault(); choose(i); });
      list.appendChild(li);
    });
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); };
  const run = async () => {
    const text = input.value.trim();
    if (!text) { items = []; close(); return; }
    const mine = ++seq;
    const c = map.getCenter();
    const [res, pre] = await Promise.all([
      searchPlaces(text, c.lat, c.lng),
      extra ? extra(text).catch(() => []) : [],
    ]);
    if (mine !== seq) return;
    items = [...pre, ...res];
    active = items.length ? 0 : -1;
    render();
  };
  const choose = (i) => {
    const r = items[i];
    if (!r || (r.route && !r.action)) return;
    close();
    input.blur();
    if (r.action) return r.action();
    input.value = r.name;
    onChoose(r);
  };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 120); });
  input.addEventListener('focus', () => { if (input.value.trim() && items.length) render(); });
  input.addEventListener('blur', () => setTimeout(close, 100));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!items.length) return;
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      render();
      list.children[active]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(timer);
      if (items.length) choose(Math.max(active, 0));
      else run().then(() => items.length && choose(0));
    } else if (e.key === 'Escape') {
      if (!list.hidden) close(); else input.blur();
    }
  });
  return { close };
}

function pinSvg() {
  const d = document.createElement('div');
  d.innerHTML = '<svg class="pin" viewBox="0 0 30 40"><path d="M15 0C6.7 0 0 6.6 0 14.7 0 25.7 15 40 15 40s15-14.3 15-25.3C30 6.6 23.3 0 15 0Z" fill="#d9480f"/><circle cx="15" cy="14.5" r="5.5" fill="#fff"/></svg>';
  return d.firstChild;
}

const q = $('q');
let resultMarker = null, lastResult = null;
suggest(q, $('results'), (r) => {
  lastResult = r;
  const ll = [r.lon, r.lat];
  resultMarker?.remove();
  resultMarker = new maplibregl.Marker({ element: pinSvg(), anchor: 'bottom' }).setLngLat(ll).addTo(map);
  resultMarker.getElement().addEventListener('click', (e) => {
    e.stopPropagation();
    placePopup({ lng: r.lon, lat: r.lat }, { title: r.name, kind: [r.kind, r.region].filter(Boolean).join(' · ') });
  });
  map.flyTo({ center: ll, zoom: r.zoom || 13, speed: 1.6 });
  popup?.remove();
}, { extra: routeSuggestion });
q.addEventListener('input', () => { $('clear').hidden = !q.value; });
$('clear').addEventListener('click', () => {
  q.value = ''; $('clear').hidden = true;
  resultMarker?.remove(); resultMarker = null; lastResult = null;
  q.focus();
});

// ---------- measure ----------
let measuring = false;
let mPoints = [];
let mMarkers = [];

function ensureMeasureLayer() {
  if (map.getSource('measure')) return;
  map.addSource('measure', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'measure-casing', type: 'line', source: 'measure', paint: { 'line-color': '#fff', 'line-width': 6, 'line-opacity': 0.8 } });
  map.addLayer({ id: 'measure-line', type: 'line', source: 'measure', paint: { 'line-color': '#d9480f', 'line-width': 3, 'line-dasharray': [2, 1.5] } });
}
function updateMeasure() {
  try {
    ensureMeasureLayer();
    map.getSource('measure').setData({
      type: 'FeatureCollection',
      features: mPoints.length > 1 ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates: mPoints }, properties: {} }] : [],
    });
  } catch { /* style still loading — the style.load handler redraws the line */ }
  let total = 0;
  for (let i = 1; i < mPoints.length; i++) total += haversine(mPoints[i - 1], mPoints[i]);
  $('measure-km').textContent = fmtMetric(total);
  $('measure-mi').textContent = fmtImperial(total);
  $('measure-hint').textContent = mPoints.length ? 'Tap to add points · drag points to adjust' : 'Tap the map to add points';
}
function addMeasurePoint(ll) {
  const el = document.createElement('div');
  el.className = 'measure-pt';
  const mk = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(ll).addTo(map);
  mPoints.push(ll);
  mMarkers.push(mk);
  mk.on('drag', () => { const p = mk.getLngLat(); mPoints[mMarkers.indexOf(mk)] = [p.lng, p.lat]; updateMeasure(); });
  el.addEventListener('click', (e) => e.stopPropagation());
  updateMeasure();
}
function clearMeasure() { mMarkers.forEach((m) => m.remove()); mMarkers = []; mPoints = []; updateMeasure(); }
function startMeasure() {
  closeReach();
  locate.close();
  measuring = true;
  popup?.remove();
  $('btn-measure').setAttribute('aria-pressed', 'true');
  $('measure-panel').hidden = false;
  map.getCanvas().style.cursor = 'crosshair';
  updateMeasure();
}
function stopMeasure() {
  measuring = false;
  clearMeasure();
  $('btn-measure').setAttribute('aria-pressed', 'false');
  $('measure-panel').hidden = true;
  map.getCanvas().style.cursor = '';
}
$('btn-measure').addEventListener('click', () => (measuring ? stopMeasure() : startMeasure()));
$('measure-done').addEventListener('click', stopMeasure);
$('measure-clear').addEventListener('click', clearMeasure);
$('measure-undo').addEventListener('click', () => { mMarkers.pop()?.remove(); mPoints.pop(); updateMeasure(); });
map.on('style.load', () => { if (mPoints.length) updateMeasure(); });

// ---------- saved places ----------
let places = store.get('saved', []);
let savedMarkers = [];

function starEl() {
  const d = document.createElement('div');
  d.innerHTML = '<svg class="saved-pin" viewBox="0 0 24 24"><path d="m12 1.8 3.1 6.4 7 .9-5.2 4.8 1.4 6.9L12 17.3l-6.3 3.5 1.4-6.9-5.2-4.8 7-.9L12 1.8Z" fill="#f2b705" stroke="#5c4300" stroke-width="1.2"/></svg>';
  return d.firstChild;
}

function renderSaved() {
  savedMarkers.forEach((m) => m.remove());
  savedMarkers = places.map((p) => {
    const mk = new maplibregl.Marker({ element: starEl() }).setLngLat([p.lon, p.lat]).addTo(map);
    mk.getElement().title = p.name;
    mk.getElement().addEventListener('click', (e) => { e.stopPropagation(); placePopup({ lng: p.lon, lat: p.lat }, { title: p.name, kind: 'Saved place' }); });
    return mk;
  });
  const list = $('saved-list');
  list.innerHTML = '';
  $('saved-empty').hidden = places.length > 0;
  $('saved-export').disabled = !places.length;
  for (const p of places) {
    const li = document.createElement('li');
    li.innerHTML = `
      <button class="go"><strong>${esc(p.name)}</strong><span>${esc(osRef(p.lat, p.lon, 8) || fmtLL(p.lat, p.lon, 4))}</span></button>
      <button class="icon-btn" data-act="rename" title="Rename" aria-label="Rename ${esc(p.name)}"><svg viewBox="0 0 24 24"><path d="M4 17.2V20h2.8l8.3-8.3-2.8-2.8L4 17.2Zm15.7-9.5-2.8-2.8 1.4-1.4a1 1 0 0 1 1.4 0l1.4 1.4a1 1 0 0 1 0 1.4l-1.4 1.4Z"/></svg></button>
      <button class="icon-btn" data-act="delete" title="Delete" aria-label="Delete ${esc(p.name)}"><svg viewBox="0 0 24 24"><path d="M7 21a2 2 0 0 1-2-2V7H4V5h5V4h6v1h5v2h-1v12a2 2 0 0 1-2 2H7Zm2-4h2V9H9v8Zm4 0h2V9h-2v8Z"/></svg></button>`;
    li.querySelector('.go').onclick = () => {
      map.flyTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 14) });
      if (matchMedia('(max-width: 600px)').matches) toggleSaved(false);
    };
    li.querySelector('[data-act=rename]').onclick = () => {
      const n = prompt('Rename', p.name);
      if (n && n.trim()) { p.name = n.trim(); store.set('saved', places); renderSaved(); }
    };
    li.querySelector('[data-act=delete]').onclick = () => {
      if (!confirm(`Delete “${p.name}”?`)) return;
      places = places.filter((x) => x !== p);
      store.set('saved', places);
      renderSaved();
    };
    list.appendChild(li);
  }
}
function addSaved(p) {
  places.unshift({ ...p, created: new Date().toISOString() });
  store.set('saved', places);
  renderSaved();
  toast(`Saved “${p.name}”`);
}
function toggleSaved(show = $('saved-panel').hidden) {
  $('saved-panel').hidden = !show;
  $('btn-saved').setAttribute('aria-pressed', String(show));
}
$('btn-saved').addEventListener('click', () => toggleSaved());
$('saved-close').addEventListener('click', () => toggleSaved(false));
$('saved-export').addEventListener('click', () => {
  const x = (s) => esc(s);
  const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Offline UK Map" xmlns="http://www.topografix.com/GPX/1/1">
${places.map((p) => `  <wpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}"><name>${x(p.name)}</name>${p.created ? `<time>${p.created}</time>` : ''}</wpt>`).join('\n')}
</gpx>
`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([gpx], { type: 'application/gpx+xml' }));
  a.download = 'saved-places.gpx';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
renderSaved();

// ---------- directions / routing ----------
const MODE_COLOR = { car: '#1c7ed6', bike: '#2f9e44', foot: '#7048e8' };
const dir = {
  open: false,
  mode: store.get('mode', 'car'),
  stops: [{ label: '', ll: null }, { label: '', ll: null }],
  route: null,
  markers: [],
  seq: 0,
};
const letter = (i) => String.fromCharCode(65 + i);
const fmtDuration = (s) => {
  const m = Math.max(1, Math.round(s / 60));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
};
const fmtDist = (m) => `${fmtMetric(m)} (${fmtImperial(m)})`;
const placeLabel = (lat, lon, name) => name || osRef(lat, lon, 8) || fmtLL(lat, lon, 4);

function renderStops() {
  const ol = $('dir-stops');
  ol.innerHTML = '';
  dir.stops.forEach((st, i) => {
    const li = document.createElement('li');
    const pos = i === 0 ? 'first' : i === dir.stops.length - 1 ? 'last' : '';
    const ph = i === 0 ? 'Start — search or click the map' : i === dir.stops.length - 1 ? 'Destination' : `Stop ${i + 1}`;
    li.innerHTML = `
      <span class="stop-badge ${pos}">${letter(i)}</span>
      <input type="search" autocomplete="off" spellcheck="false" placeholder="${ph}" aria-label="${esc(ph)}" value="${esc(st.label)}">
      ${dir.stops.length > 2 ? `<button class="icon-btn" data-act="remove" title="Remove stop" aria-label="Remove stop ${letter(i)}"><svg viewBox="0 0 24 24"><path d="m6.4 5 5.6 5.6L17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4Z"/></svg></button>` : ''}
      <ul class="results" role="listbox" hidden></ul>`;
    const input = li.querySelector('input');
    suggest(input, li.querySelector('.results'), (r) => setStop(i, { label: r.name, ll: [r.lon, r.lat] }, { fit: true, focusNext: true }), { extra: routeSuggestion });
    input.addEventListener('input', () => { if (!input.value) { st.ll = null; st.label = ''; updateRoute(); } });
    li.querySelector('[data-act=remove]')?.addEventListener('click', () => {
      dir.stops.splice(i, 1);
      renderStops();
      updateRoute({ fit: true });
    });
    ol.appendChild(li);
  });
  $('dir-hint').hidden = !dir.stops.some((s) => !s.ll);
  renderStopMarkers();
}

function renderStopMarkers() {
  dir.markers.forEach((m) => m.remove());
  dir.markers = [];
  if (!dir.open) return;
  dir.stops.forEach((st, i) => {
    if (!st.ll) return;
    const el = document.createElement('div');
    el.className = `stop-pin ${i === 0 ? 'first' : i === dir.stops.length - 1 ? 'last' : ''}`;
    el.textContent = letter(i);
    el.title = `${letter(i)}: ${st.label} — drag to move`;
    const mk = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(st.ll).addTo(map);
    mk.on('dragend', () => {
      const p = mk.getLngLat();
      setStop(i, { label: placeLabel(p.lat, p.lng), ll: [p.lng, p.lat] });
    });
    el.addEventListener('click', (e) => e.stopPropagation());
    dir.markers.push(mk);
  });
}

function setStop(i, stop, opts = {}) {
  dir.stops[i] = stop;
  renderStops();
  if (opts.focusNext) $('dir-stops').querySelector('input:placeholder-shown')?.focus();
  updateRoute(opts);
}

function openDirections() {
  if (dir.open) return;
  locate.close();
  dir.open = true;
  $('dir-panel').hidden = false;
  document.querySelector('.topbar').hidden = true;
  if (measuring) stopMeasure();
  popup?.remove();
  // Coming from "What can I get to?": start from the same place, the same way.
  const fromReach = reachState.open;
  if (fromReach) {
    if (reachState.ll && !dir.stops[0].ll) dir.stops[0] = { label: reachState.label, ll: reachState.ll };
    dir.mode = reachState.mode;
    closeReach();
    document.querySelector('.topbar').hidden = true;
  }
  // A searched place becomes the destination.
  if (lastResult && !fromReach && !dir.stops.some((s) => s.ll)) {
    dir.stops[dir.stops.length - 1] = { label: lastResult.name, ll: [lastResult.lon, lastResult.lat] };
    resultMarker?.remove();
  }
  renderModes();
  renderStops();
  updateRoute();
  $('dir-stops').querySelector('input:placeholder-shown')?.focus();
}

function closeDirections() {
  if (!dir.open) return;
  dir.open = false;
  $('dir-panel').hidden = true;
  document.querySelector('.topbar').hidden = false;
  dir.route = null;
  renderStopMarkers();
  drawRoute();
  if (lastResult && resultMarker) resultMarker.addTo(map);
}

function renderModes() {
  document.querySelectorAll('.modes [data-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === dir.mode)));
}

function drawRoute() {
  const data = { type: 'FeatureCollection', features: dir.route ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates: dir.route.coordinates }, properties: {} }] : [] };
  try {
    if (!map.getSource('route')) {
      map.addSource('route', { type: 'geojson', data });
      const before = map.getLayer('measure-casing') ? 'measure-casing' : undefined;
      map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 5, 14, 10] } }, before);
      map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': MODE_COLOR[dir.mode], 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 3, 14, 6] } }, before);
    } else {
      map.getSource('route').setData(data);
    }
    map.setPaintProperty('route-line', 'line-color', MODE_COLOR[dir.route?.mode || dir.mode]);
    map.setPaintProperty('route-line', 'line-dasharray', (dir.route?.mode || dir.mode) === 'foot' ? [1, 1.5] : [1, 0]);
  } catch { /* style still loading — redrawn on style.load */ }
}
map.on('style.load', () => { if (dir.route) drawRoute(); });

/** The printable sheet gets the trip in its address, so it can be bookmarked or reloaded. */
const sheetLink = (stops) => `sheet.html#${encodeURIComponent(JSON.stringify({ mode: dir.mode, stops: stops.map(({ label, ll }) => ({ label, ll })) }))}`;

async function updateRoute({ fit = false } = {}) {
  const pts = dir.stops.filter((s) => s.ll);
  const summary = $('dir-summary'), steps = $('dir-steps');
  if (pts.length < 2) {
    dir.route = null;
    drawRoute();
    summary.innerHTML = '';
    steps.innerHTML = '';
    if (pts.length === 1 && fit) map.flyTo({ center: pts[0].ll, zoom: Math.max(map.getZoom(), 13) });
    return;
  }
  const mine = ++dir.seq;
  summary.innerHTML = '<span class="busy">Finding route…</span>';
  const url = `/api/route?mode=${dir.mode}&points=${pts.map((s) => s.ll.map((v) => v.toFixed(6)).join(',')).join(';')}`;
  let res, body;
  try {
    res = await fetch(url);
    body = await res.json();
  } catch {
    body = { error: 'Could not reach the map server — is it still running?' };
  }
  if (mine !== dir.seq) return;
  if (!res?.ok) {
    dir.route = null;
    drawRoute();
    steps.innerHTML = '';
    summary.innerHTML = `<span class="error">${esc(body.error || 'No route found')}</span>`;
    return;
  }
  dir.route = body;
  drawRoute();
  const arrive = new Date(Date.now() + body.duration * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const usedIdx = dir.stops.map((s, i) => (s.ll ? i : -1)).filter((i) => i >= 0);
  summary.innerHTML = `
    <div class="big">${fmtDuration(body.duration)}<span class="sub">${fmtDist(body.distance)}</span></div>
    <div class="hint">Arrive around ${arrive}${body.mode === 'car' ? ' · typical speeds, no live traffic' : ''}</div>
    ${body.legs.length > 1 ? `<ul class="legs">${body.legs.map((l, i) => `<li>${letter(usedIdx[i])} → ${letter(usedIdx[i + 1])}: ${fmtDuration(l.duration)} · ${fmtMetric(l.distance)}</li>`).join('')}</ul>` : ''}
    <a class="btn small" target="_blank" href="${esc(sheetLink(pts))}" title="Printable route, grid references, bearings, backup route and key places">Grab sheet</a>`;
  steps.innerHTML = '';
  for (const st of body.steps) {
    const li = document.createElement('li');
    if (st.arrive) li.className = 'arrive';
    li.innerHTML = `<span>${esc(st.text)}</span>${st.distance ? `<span class="d">${fmtMetric(st.distance)}</span>` : ''}`;
    li.addEventListener('click', () => map.flyTo({ center: st.location, zoom: Math.max(map.getZoom(), 16) }));
    steps.appendChild(li);
  }
  if (fit) {
    const b = new maplibregl.LngLatBounds();
    body.coordinates.forEach((c) => b.extend(c));
    const panel = $('dir-panel');
    const wide = innerWidth > 600;
    map.fitBounds(b, { padding: { top: wide ? 60 : panel.offsetHeight + 20, bottom: 60, left: wide ? panel.offsetWidth + 70 : 30, right: 70 }, maxZoom: 16 });
  }
}

$('btn-directions').addEventListener('click', openDirections);
$('dir-close').addEventListener('click', closeDirections);
$('dir-add').addEventListener('click', () => {
  dir.stops.push({ label: '', ll: null });
  renderStops();
  $('dir-stops').lastElementChild.querySelector('input').focus();
});
$('dir-reverse').addEventListener('click', () => {
  dir.stops.reverse();
  renderStops();
  updateRoute();
});
document.querySelectorAll('.modes [data-mode]').forEach((b) => b.addEventListener('click', () => {
  dir.mode = b.dataset.mode;
  store.set('mode', dir.mode);
  renderModes();
  updateRoute();
}));

/** Called by map clicks and popup buttons. which: 'from' | 'to' | 'add' | 'next' */
function directionsAt(ll, label, which) {
  openDirections();
  const n = dir.stops.length;
  const stop = { label, ll };
  if (which === 'from') return setStop(0, stop, { fit: true });
  if (which === 'to') return setStop(n - 1, stop, { fit: true });
  const empty = dir.stops.findIndex((s) => !s.ll);
  if (which === 'next' && empty >= 0) return setStop(empty, stop, { fit: dir.stops.filter((s) => s.ll).length >= 1 });
  dir.stops.splice(Math.max(1, n - 1), 0, stop); // add as a stop before the destination
  renderStops();
  updateRoute();
}

// ---------- resources: water, medical, food, fuel, shelter, tools ----------
const catById = new Map(CATEGORIES.map((c) => [c.id, c]));
const badge = (c) => `<span class="badge" style="--c:${c.color}" aria-hidden="true">${c.letter}</span>`;
const shownCats = new Set(store.get('resources', []).filter((id) => catById.has(id)));
const resourceData = { type: 'FeatureCollection', features: [] };
let resourceSeq = 0;
const NO_RESOURCES = 'Not set up yet. In the app folder run: npm run setup-data -- --only=resources (no internet needed).';

function drawResources() {
  try {
    if (map.getSource('resources')) { map.getSource('resources').setData(resourceData); return; }
    map.addSource('resources', { type: 'geojson', data: resourceData });
    map.addLayer({ id: 'resources-dot', type: 'circle', source: 'resources', paint: {
      'circle-color': ['get', 'color'],
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, 3.5, 12, 6, 15, 10],
      'circle-stroke-color': '#fff',
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 7, 0.5, 13, 1.5],
    } });
    map.addLayer({ id: 'resources-letter', type: 'symbol', source: 'resources', minzoom: 12.5,
      layout: { 'text-field': ['get', 'letter'], 'text-font': ['Noto Sans Medium'], 'text-size': ['interpolate', ['linear'], ['zoom'], 12.5, 8, 15, 12], 'text-allow-overlap': true, 'text-ignore-placement': true },
      paint: { 'text-color': '#fff' } });
  } catch { /* style still loading — redrawn on style.load */ }
}

async function updateResources() {
  const mine = ++resourceSeq;
  const hint = $('resource-menu').querySelector('.hint');
  let body = { items: [], tooMany: [] };
  if (shownCats.size) {
    const b = map.getBounds();
    const bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((v) => v.toFixed(5)).join(',');
    try {
      const res = await fetch(`/api/resources?cats=${[...shownCats].join(',')}&bbox=${bbox}`);
      body = await res.json();
      if (!res.ok) body = { items: [], tooMany: [], error: res.status === 503 ? NO_RESOURCES : body.error };
    } catch { body.error = 'Could not reach the map server.'; }
    if (mine !== resourceSeq) return;
  }
  resourceData.features = body.items.map((r) => {
    const c = catById.get(r.cat);
    return { type: 'Feature', geometry: { type: 'Point', coordinates: [r.lon, r.lat] }, properties: { ...r, color: c.color, letter: c.letter } };
  });
  drawResources();
  const hidden = body.tooMany.map((id) => catById.get(id).label.toLowerCase());
  const msg = body.error || (hidden.length ? `Zoom in to see ${hidden.join(', ')}` : '');
  if (msg && msg !== hint.textContent) toast(msg);
  hint.textContent = msg;
  hint.hidden = !msg;
}

function renderResourceMenu() {
  $('resource-menu').querySelectorAll('[data-cat]').forEach((b) => b.setAttribute('aria-checked', String(shownCats.has(b.dataset.cat))));
  $('btn-resources').setAttribute('aria-pressed', String(shownCats.size > 0));
}
$('resource-menu').innerHTML = `${CATEGORIES.map((c) => `<button role="menuitemcheckbox" data-cat="${c.id}">${badge(c)}${c.label}</button>`).join('')}<p class="hint" hidden></p>`;
$('resource-menu').addEventListener('click', (e) => {
  const id = e.target.closest('[data-cat]')?.dataset.cat;
  if (!id) return;
  if (!shownCats.delete(id)) shownCats.add(id);
  store.set('resources', [...shownCats]);
  renderResourceMenu();
  updateResources();
});
const toggleResourceMenu = (show = $('resource-menu').hidden) => { $('resource-menu').hidden = !show; if (show) $('style-menu').hidden = true; };
$('btn-resources').addEventListener('click', () => toggleResourceMenu());
document.addEventListener('click', (e) => { if (!e.target.closest('#resource-menu, #btn-resources')) toggleResourceMenu(false); });
renderResourceMenu();
map.on('moveend', () => { if (shownCats.size) updateResources(); });

// ---------- what can I get to? ----------
const REACH_COLOR = '#7048e8'; // not blue or green, so rivers and woods still show through
const reachState = { open: false, mode: store.get('reachMode', 'foot'), minutes: store.get('reachMinutes', 60), label: '', ll: null, result: null, marker: null, seq: 0 };
const fmtLimit = (m) => (m < 60 ? `${m} min` : m === 60 ? '1 hour' : `${m / 60} hours`);

function drawReach() {
  const areas = reachState.result?.areas || [];
  const data = { type: 'FeatureCollection', features: areas.map((a) => ({ type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: a.coordinates }, properties: { minutes: a.minutes } })) };
  try {
    if (!map.getSource('reach')) {
      map.addSource('reach', { type: 'geojson', data });
      // Under the labels, so place names stay readable.
      const before = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
      map.addLayer({ id: 'reach-fill', type: 'fill', source: 'reach', paint: { 'fill-color': REACH_COLOR, 'fill-opacity': DARK.has(flavor) ? 0.1 : 0.17, 'fill-antialias': false } }, before);
      map.addLayer({ id: 'reach-line', type: 'line', source: 'reach', paint: { 'line-color': REACH_COLOR, 'line-width': 1.5, 'line-opacity': 0.8 } }, before);
    } else map.getSource('reach').setData(data);
  } catch { /* style still loading — redrawn on style.load */ }
}
map.on('style.load', () => {
  if (reachState.result) drawReach();
  if (shownCats.size) updateResources();
});

function renderReachControls() {
  document.querySelectorAll('[data-rmode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.rmode === reachState.mode)));
  document.querySelectorAll('[data-minutes]').forEach((b) => b.setAttribute('aria-checked', String(+b.dataset.minutes === reachState.minutes)));
}

function renderReachList() {
  const box = $('reach-list');
  box.innerHTML = '';
  const r = reachState.result;
  if (!r) return;
  if (!r.categories) { box.innerHTML = `<p class="hint">${esc(NO_RESOURCES)}</p>`; return; }
  for (const { id, count, nearest } of r.categories) {
    const c = catById.get(id), first = nearest[0];
    const el = document.createElement('details');
    el.innerHTML = `
      <summary>${badge(c)}<span class="what"><strong>${c.label}</strong> <span class="sub">${count.toLocaleString()}</span>
        <span class="near">${first ? esc(first.name) : 'None found in this area'}</span></span>
        ${first ? `<span class="d">${fmtDuration(first.seconds)}</span>` : ''}</summary>
      <ul>${nearest.map((p, i) => `<li><button data-i="${i}"><span>${esc(p.name)}${p.name !== p.kind ? `<small>${esc(p.kind)}</small>` : ''}</span><span class="d">${fmtDuration(p.seconds)}</span></button></li>`).join('')}</ul>`;
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-i]');
      if (!b) return;
      const p = nearest[+b.dataset.i];
      // Keep the place and its popup clear of the panel.
      const wide = innerWidth > 600, panel = $('reach-panel');
      map.flyTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 15), offset: wide ? [panel.offsetWidth / 2, 80] : [0, panel.offsetHeight / 2 + 60] });
      placePopup({ lng: p.lon, lat: p.lat }, { title: p.name, kind: `${p.kind} · about ${fmtDuration(p.seconds)} away` });
    });
    box.appendChild(el);
  }
}

async function updateReach({ fit = false } = {}) {
  const mine = ++reachState.seq;
  const summary = $('reach-summary');
  if (!reachState.ll) {
    reachState.result = null;
    drawReach(); renderReachList();
    summary.textContent = 'Pick a starting point to see how far you can get and what’s there.';
    return;
  }
  summary.textContent = 'Working it out…';
  let res, body;
  try {
    res = await fetch(`/api/reach?mode=${reachState.mode}&minutes=${reachState.minutes}&point=${reachState.ll.map((v) => v.toFixed(6)).join(',')}`);
    body = await res.json();
  } catch { body = { error: 'Could not reach the map server — is it still running?' }; }
  if (mine !== reachState.seq) return;
  reachState.result = res?.ok ? body : null;
  drawReach();
  renderReachList();
  if (!res?.ok) { summary.innerHTML = `<span class="error">${esc(body.error || 'Something went wrong')}</span>`; return; }
  const shades = body.areas.map((a) => fmtLimit(a.minutes)).reverse();
  summary.textContent = `Shaded from dark to light: ${shades.join(', ')}. ${reachState.mode === 'car' ? 'Typical speeds, no live traffic. ' : ''}Map data may be out of date, so places may have closed.`;
  if (fit) {
    const b = new maplibregl.LngLatBounds();
    body.areas[0].coordinates.forEach((poly) => poly[0].forEach((c) => b.extend(c)));
    if (b.isEmpty()) return;
    const wide = innerWidth > 600, panel = $('reach-panel');
    map.fitBounds(b, { padding: { top: wide ? 40 : panel.offsetHeight + 20, bottom: 50, left: wide ? panel.offsetWidth + 40 : 20, right: 70 }, maxZoom: 16 });
  }
}

function setReachOrigin({ label, ll }, opts = { fit: true }) {
  Object.assign(reachState, { label, ll });
  $('reach-q').value = label;
  reachState.marker?.remove();
  const el = document.createElement('div');
  el.className = 'stop-pin first';
  el.title = `Start: ${label} — drag to move`;
  const mk = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(ll).addTo(map);
  mk.on('dragend', () => { const p = mk.getLngLat(); setReachOrigin({ label: placeLabel(p.lat, p.lng), ll: [p.lng, p.lat] }, {}); });
  el.addEventListener('click', (e) => e.stopPropagation());
  reachState.marker = mk;
  updateReach(opts);
}

function openReach(origin) {
  if (!reachState.open) {
    locate.close();
    if (dir.open) closeDirections();
    if (measuring) stopMeasure();
    popup?.remove();
    reachState.open = true;
    $('reach-panel').hidden = false;
    document.querySelector('.topbar').hidden = true;
    $('btn-reach').setAttribute('aria-pressed', 'true');
    renderReachControls();
  }
  // Start from the place given, or the one searched for, or the last one used here.
  origin ??= lastResult ? { label: lastResult.name, ll: [lastResult.lon, lastResult.lat] } : reachState.ll && { label: reachState.label, ll: reachState.ll };
  if (origin) setReachOrigin(origin);
  else { updateReach(); $('reach-q').focus(); }
}

function closeReach() {
  if (!reachState.open) return;
  reachState.open = false;
  reachState.seq++;
  reachState.result = null;
  reachState.marker?.remove();
  $('reach-panel').hidden = true;
  document.querySelector('.topbar').hidden = false;
  $('btn-reach').setAttribute('aria-pressed', 'false');
  drawReach();
  renderReachList();
}

suggest($('reach-q'), $('reach-results'), (r) => setReachOrigin({ label: r.name, ll: [r.lon, r.lat] }));
$('reach-q').addEventListener('input', () => {
  if ($('reach-q').value) return;
  reachState.ll = null; reachState.label = '';
  reachState.marker?.remove();
  updateReach();
});
$('btn-reach').addEventListener('click', () => (reachState.open ? closeReach() : openReach()));
$('reach-close').addEventListener('click', closeReach);
document.querySelectorAll('[data-rmode]').forEach((b) => b.addEventListener('click', () => {
  reachState.mode = b.dataset.rmode;
  store.set('reachMode', reachState.mode);
  renderReachControls();
  updateReach({ fit: true });
}));
document.querySelectorAll('[data-minutes]').forEach((b) => b.addEventListener('click', () => {
  reachState.minutes = +b.dataset.minutes;
  store.set('reachMinutes', reachState.minutes);
  renderReachControls();
  updateReach({ fit: true });
}));

// ---------- where am I? ----------
const locate = createLocate({
  map, Marker: maplibregl.Marker, LngLatBounds: maplibregl.LngLatBounds, $, esc, store, suggest, placePopup, placeLabel, fmtMetric,
  describe: (lat, lon) => osRef(lat, lon, 8) || fmtLL(lat, lon, 4),
  onOpen: () => {
    closeDirections();
    closeReach();
    if (measuring) stopMeasure();
    popup?.remove();
    document.querySelector('.topbar').hidden = true;
  },
  onClose: () => { document.querySelector('.topbar').hidden = false; },
});

// ---------- typed routes: "SW1A 1AA to BA1 1AA", "walk from X to Y via Z" ----------
const MODE_NAME = { car: 'Driving', bike: 'Cycling', foot: 'Walking' };

/** Search-box hook: turns a typed route request into one suggestion above the normal results. */
async function routeSuggestion(text) {
  const p = parseRouteQuery(text);
  if (!p) return [];
  const c = map.getCenter();
  let bias = [c.lng, c.lat];
  const stops = [];
  for (const part of p.stops) {
    if (part === null) { stops.push(null); continue; }
    if (part === 'here') { stops.push(myPosition ? { label: 'Your location', ll: myPosition } : null); continue; }
    // Each place is looked up near the one before it, so "Newport" after "Cardiff" finds the Welsh one.
    const [r] = await searchPlaces(part, bias[1], bias[0]);
    if (!r) return [{ route: true, name: `Can't find “${part}”`, kind: 'Directions', region: 'check the spelling, or add the stops one at a time' }];
    stops.push({ label: r.name, ll: [r.lon, r.lat], region: r.region });
    bias = [r.lon, r.lat];
  }
  const mode = p.mode || dir.mode;
  const filled = stops.filter(Boolean);
  const where = filled.length > 2 ? `${filled.length} stops` : filled.map((s) => (s.region || '').split(',')[0]).filter(Boolean).join(' → ');
  return [{
    route: true,
    name: stops.map((s) => (s ? s.label : 'Choose a start')).join(' → '),
    kind: `${MODE_NAME[mode]} directions`,
    region: where,
    action: () => planRoute(stops, p.mode, p.stops.includes('here') && !myPosition),
  }];
}

function planRoute(stops, mode, needsLocation) {
  if (mode) { dir.mode = mode; store.set('mode', mode); }
  dir.stops = stops.map((s) => (s ? { label: s.label, ll: s.ll } : { label: '', ll: null }));
  q.value = ''; $('clear').hidden = true;
  resultMarker?.remove(); resultMarker = null; lastResult = null;
  if (dir.open) { renderModes(); renderStops(); } else openDirections();
  updateRoute({ fit: true });
  if (needsLocation) toast('Tap the location button (top right) to use where you are, or type a start');
}

// ---------- keyboard shortcuts ----------
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === '/') { e.preventDefault(); q.focus(); q.select(); }
  else if (e.key === 'm' || e.key === 'M') measuring ? stopMeasure() : startMeasure();
  else if (e.key === 's' || e.key === 'S') toggleSaved();
  else if (e.key === 'd' || e.key === 'D') dir.open ? closeDirections() : openDirections();
  else if (e.key === 'r' || e.key === 'R') toggleResourceMenu();
  else if (e.key === 't' || e.key === 'T') { e.preventDefault(); reachState.open ? closeReach() : openReach(); }
  else if (e.key === 'w' || e.key === 'W') { e.preventDefault(); locate.isOpen() ? locate.close() : locate.open(); }
  else if (e.key === 'Escape') { popup?.remove(); toggleResourceMenu(false); if (measuring) stopMeasure(); else if (dir.open) closeDirections(); else if (reachState.open) closeReach(); else locate.close(); toggleSaved(false); $('style-menu').hidden = true; }
});
