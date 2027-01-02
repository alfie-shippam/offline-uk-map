import * as maplibregl from '/vendor/maplibre-gl/maplibre-gl.mjs';
import { gridRef, inGB } from './osgrid.js';
import { plusCode } from './plus-code.js';
import { buildStyle, tintedIcons } from './map-style.js';
import { parseRouteQuery } from './route-query.js';
import { CATEGORIES } from './resources.js';
import { createLocate } from './locate.js';
import { THEMES, createThemes, css } from './themes.js';
import { addGrid, createMargin } from './grid.js';
import { markSvg, markEl } from './marks.js';
import { daylight, arrivalLight } from './sun.js';

const { pmtiles } = window;
const $ = (id) => document.getElementById(id);
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(`ukmap.${k}`)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem(`ukmap.${k}`, JSON.stringify(v)),
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const UK_BOUNDS = [[-14, 47.5], [7, 62.5]];
const DEFAULT_VIEW = { center: [-3.2, 54.7], zoom: 5 };

// ---------- helpers ----------
let toastTimer;
function toast(msg, action) {
  const t = $('toast'), b = t.querySelector('button');
  t.querySelector('span').textContent = msg;
  b.hidden = !action;
  if (action) { b.textContent = action.label; b.onclick = () => { t.hidden = true; action.run(); }; }
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, action ? 7000 : 2600);
}

/** Asks for a name. In the page rather than a browser prompt, which would be bright white at night. */
function askName(title, value) {
  const d = $('ask'), input = $('ask-input');
  $('ask-title').textContent = title;
  input.value = value;
  d.returnValue = '';
  d.showModal();
  input.select();
  return new Promise((resolve) => d.addEventListener('close', () => resolve(d.returnValue === 'ok' ? input.value.trim() : null), { once: true }));
}
$('ask-cancel').addEventListener('click', () => $('ask').close());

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

maplibregl.addProtocol('icons', tintedIcons);

// ---------- panels: one at a time, beside the map rather than over it ----------
const PANELS = ['dir', 'reach', 'locate', 'measure', 'near', 'saved', 'light'];
const SIDE_PANELS = ['near', 'saved', 'light']; // open on top of a tool without closing it
const view = () => document.body.dataset.view;
function show(name) {
  const before = view(), hadFocus = document.activeElement?.closest('.tool');
  document.body.dataset.view = name;
  for (const p of PANELS) $(`${p}-panel`).hidden = p !== name;
  document.querySelectorAll('[data-opens]').forEach((b) => b.setAttribute('aria-current', String(b.dataset.opens === name)));
  if (name !== 'home') setDock(true);
  else if (hadFocus) document.querySelector(`[data-opens="${before}"]`)?.focus({ preventScroll: true });
  map.resize(); // now, so that fitting a route uses the new size
}
/** Shows whichever tool is in use. */
const showTool = () => show(dir.open ? 'dir' : reachState.open ? 'reach' : locate.isOpen() ? 'locate' : measuring ? 'measure' : 'home');
function closeTool() {
  popup?.remove();
  if (SIDE_PANELS.includes(view())) showTool();
  else if (measuring) stopMeasure();
  else if (dir.open) closeDirections();
  else if (reachState.open) closeReach();
  else locate.close();
}
function setDock(on) {
  document.body.dataset.dock = on ? 'shown' : 'hidden';
  $('btn-show').hidden = on;
  map.resize();
}
$('btn-hide').addEventListener('click', () => setDock(false));
$('btn-show').addEventListener('click', () => setDock(true));
document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', closeTool));
const toggleSide = (name) => (view() === name ? showTool() : show(name));
for (const p of SIDE_PANELS) $(`btn-${p}`).addEventListener('click', () => toggleSide(p));

const themes = createThemes({
  save: (st) => store.set('theme', st),
  place: () => { const c = map.getCenter(); return [c.lat, c.lng]; },
  onChange: () => { recolour(); renderLight(); },
});

const saved = store.get('view', null);
const map = new maplibregl.Map({
  container: 'map',
  style: buildStyle(themes.current()),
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
map.addControl(new maplibregl.ScaleControl({ maxWidth: 90 }), 'bottom-left');
// The compass only matters once the map has been turned or tilted.
const showTurned = () => $('map').classList.toggle('turned', Math.abs(map.getBearing()) > 0.5 || map.getPitch() > 0.5);
map.on('rotate', showTurned);
map.on('pitch', showTurned);
showTurned();
// The credits fold away to a small © after a few seconds.
map.once('load', () => setTimeout(() => {
  const credits = document.querySelector('.maplibregl-ctrl-attrib');
  credits?.classList.remove('maplibregl-compact-show');
  credits?.removeAttribute('open');
}, 6000));
let myPosition = null; // last GPS fix, used for "from here" in typed routes
geolocate.on('geolocate', (p) => { myPosition = [p.coords.longitude, p.coords.latitude]; });
geolocate.on('error', (e) => {
  toast(e.code === 1 ? 'Location permission denied' : 'Location unavailable — this device needs GPS (Wi-Fi positioning needs internet)');
});

// ---------- drawing on the map, in the theme's colours ----------
const overlays = new Map(); // layer id -> function giving its paint in the current theme
function addOverlay(layer, paint, before) {
  overlays.set(layer.id, paint);
  map.addLayer({ ...layer, paint: paint() }, before);
}
/** Repaints the map in place, so changing theme never blanks it or loses what is drawn on it. */
function recolour() {
  if (!map.isStyleLoaded() && !map.getLayer('grid-100')) { map.once('style.load', recolour); return; }
  const next = buildStyle(themes.current());
  const paint = (id, props) => { for (const [k, v] of Object.entries(props)) map.setPaintProperty(id, k, v); };
  for (const l of next.layers) if (l.paint) paint(l.id, l.paint);
  for (const [id, get] of overlays) if (map.getLayer(id)) paint(id, get());
  if (map.getStyle().sprite !== next.sprite) map.setSprite(next.sprite);
  if (map.getLayer('resources-dot')) { drawResourceIcons(); map.setLayoutProperty('resources-dot', 'icon-size', resourceSize()); }
  margin.redraw();
}

let readout = null;
const margin = createMargin({
  canvas: $('margin'), map, css, pointer: () => readout && [readout.lon, readout.lat],
  onScale: (metres, name) => { $('barscale').textContent = `${name} (${metres < 1000 ? `${Math.round(metres * 1.0936)} yd` : `${+(metres / 1609.344).toFixed(1)} mi`})`; },
});
let grid = null;
map.on('style.load', () => { grid = addGrid({ map, addLayer: addOverlay, css, visible: () => themes.state.details }); margin.redraw(); });

map.on('moveend', () => {
  const c = map.getCenter();
  store.set('view', { center: [c.lng, c.lat], zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() });
});

// ---------- coordinates readout ----------
const touch = matchMedia('(pointer: coarse)').matches;
function showCoords(lat, lon, what) {
  readout = { lat, lon };
  const g = osRef(lat, lon, 8);
  $('coords-what').textContent = what;
  $('coords-main').textContent = g || fmtLL(lat, lon, 4);
  $('coords-more').textContent = g ? fmtLL(lat, lon) : 'Outside the National Grid';
  margin.redraw();
}
const showCentre = () => { const c = map.getCenter(); showCoords(c.lat, c.lng, 'Middle of the map'); };
map.on('load', showCentre);
map.on(touch ? 'move' : 'moveend', showCentre);
if (!touch) map.on('mousemove', (e) => showCoords(e.lngLat.lat, e.lngLat.lng, 'Under the pointer'));
$('coords').addEventListener('click', () => {
  if (!readout) return;
  const g = osRef(readout.lat, readout.lon, 10);
  copy(g ? `${g} (${fmtLL(readout.lat, readout.lon)})` : fmtLL(readout.lat, readout.lon));
});

function showDaylight() {
  const c = map.getCenter();
  $('daylight').textContent = daylight(new Date(), c.lat, c.lng).text;
}
map.on('moveend', showDaylight);
map.on('load', showDaylight);
setInterval(showDaylight, 30000);

// ---------- popups ----------
let popup = null;
function placePopup(lngLat, { title, kind, elevation } = {}) {
  const { lat, lng: lon } = lngLat;
  const g = osRef(lat, lon, 10), plus = plusCode(lat, lon);
  const el = document.createElement('div');
  el.className = 'pop';
  const about = [kind, elevation != null && `${Math.round(elevation)} m (${Math.round(elevation * 3.28084)} ft)`].filter(Boolean).join(' · ');
  const canAdd = dir.open && dir.stops.every((s) => s.ll);
  el.innerHTML = `
    <h3>${esc(title || 'Dropped pin')}</h3>
    ${about ? `<p>${esc(about)}</p>` : ''}
    <p class="ref">${g || fmtLL(lat, lon)}</p>
    <div class="acts">
      <button class="btn primary" data-act="to">Directions</button>
      ${canAdd ? '<button class="btn" data-act="add">Add stop</button>' : '<button class="btn" data-act="save">Save</button>'}
      <button class="btn" data-act="more" aria-expanded="false">More</button>
    </div>
    <div class="more" hidden>
      ${canAdd ? '<button data-act="save">Save</button>' : ''}
      <button data-act="from">Directions from here</button>
      <button data-act="reach">What can I get to from here?</button>
      <button data-act="measure">Measure from here</button>
      <button data-act="copy">Copy location</button>
      <dl>
        ${g ? `<dt>Lat, lon</dt><dd>${fmtLL(lat, lon)}</dd>` : ''}
        <dt>Plus Code</dt><dd>${plus}</dd>
      </dl>
    </div>`;
  const moreBtn = el.querySelector('[data-act=more]'), more = el.querySelector('.more');
  const showMore = (on) => { more.hidden = !on; moreBtn.setAttribute('aria-expanded', String(on)); };
  showMore(themes.state.details);
  moreBtn.onclick = () => { showMore(more.hidden); bringIntoView(popup); };
  el.querySelector('[data-act=save]').onclick = async () => {
    const name = await askName('Name this place', title || g || fmtLL(lat, lon));
    if (name === null) return;
    addSaved({ name: name || 'Saved place', lat, lon });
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
  popup = new maplibregl.Popup({ maxWidth: '310px', offset: 18 }).setLngLat(lngLat).setDOMContent(el).addTo(map);
  const opened = popup;
  if (map.isMoving()) map.once('moveend', () => bringIntoView(opened)); else bringIntoView(opened);
  return popup;
}
/** Nudges the map if the popup would be cut off at its edge, which on a phone it often would.
 *  Looks again afterwards, since the popup can swap sides as the map moves. */
function bringIntoView(p, tries = 3) {
  if (!p.isOpen() || !tries) return;
  const box = p.getElement().getBoundingClientRect(), frame = map.getContainer().getBoundingClientRect();
  const past = (lo, hi, from, to) => (hi > to - 4 ? Math.min(hi - to + 4, lo - from - 4) : lo < from + 4 ? lo - from - 4 : 0);
  const x = past(box.left, box.right, frame.left, frame.right), y = past(box.top, box.bottom, frame.top, frame.bottom);
  if (!x && !y) return;
  map.once('moveend', () => bringIntoView(p, tries - 1));
  map.panBy([x, y], { duration: 200 });
}

const prettyKind = (k) => (k ? k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '');

const ROAD_KIND = { highway: 'Motorway', path: 'Path', rail: 'Railway', ferry: 'Ferry' };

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
    kind: f?.sourceLayer === 'roads' ? ROAD_KIND[p.kind] ?? 'Road' : prettyKind(p.kind_detail || p.kind),
    elevation: p.elevation ?? null,
  });
});

// ---------- light: themes ----------
/** A scrap of map in each theme's own colours. */
const swatch = ({ id, map: m }) => `<span class="swatch" data-theme="${id}"><svg viewBox="0 0 88 54" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
  <path fill="${m.land}" d="M0 0h88v54H0z"/><path fill="${m.wood}" d="M50 0h38v20L70 28 52 18Z"/><path fill="${m.water}" d="M0 36c16-8 24 4 38 2s16 6 22 16H0Z"/>
  <path fill="none" stroke="${m.casing}" stroke-width="5.5" d="M0 22c20 0 30-6 44 4s24 14 44 12"/><path fill="none" stroke="${m.a}" stroke-width="3.5" d="M0 22c20 0 30-6 44 4s24 14 44 12"/>
  <g fill="none" stroke="var(--mark)" stroke-width="2.2"><path d="m17 5 5.5 9h-11Z"/><path d="M22 14 61 33"/><circle cx="66" cy="36" r="5.5"/></g></svg></span>`;
$('theme-list').innerHTML = THEMES.map((t) => `<button role="radio" data-pick="${t.id}">${swatch(t)}<span><strong>${t.name}</strong><small>${t.when}</small></span></button>`).join('');

function renderLight() {
  const st = themes.state;
  document.querySelectorAll('[data-pick]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.pick === st.now)));
  document.querySelectorAll('[data-auto]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.auto === st.auto)));
  $('theme-says').textContent = themes.describe();
  $('theme-lum').value = Math.round((1 - st.lum) * 100);
  $('theme-details').checked = st.details;
}
$('theme-list').addEventListener('click', (e) => { const id = e.target.closest('[data-pick]')?.dataset.pick; if (id) { themes.pick(id); renderLight(); } });
$('theme-auto').addEventListener('click', (e) => { const mode = e.target.closest('[data-auto]')?.dataset.auto; if (mode) { themes.setAuto(mode); renderLight(); } });
$('theme-lum').addEventListener('input', (e) => themes.setLum(1 - e.target.value / 100));
/** Grid lines, the numbered margin and live grid references: there when you need them, out of the way when you don't. */
function setDetails(on) {
  themes.state.details = on;
  themes.apply();
  grid?.show(on);
  map.resize();
  margin.redraw();
  renderLight();
}
$('theme-details').addEventListener('change', (e) => setDetails(e.target.checked));
const dayNight = () => { themes.toggle(); renderLight(); toast(`${themes.current().name} theme`); };
themes.apply();
themes.refresh();
renderLight();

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

const q = $('q');
let resultMarker = null, lastResult = null;
suggest(q, $('results'), (r) => {
  lastResult = r;
  const ll = [r.lon, r.lat];
  resultMarker?.remove();
  resultMarker = new maplibregl.Marker({ element: markEl('place', '', { size: 40 }) }).setLngLat(ll).addTo(map);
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
  addOverlay({ id: 'measure-casing', type: 'line', source: 'measure' }, () => ({ 'line-color': css('--paper'), 'line-width': 6, 'line-opacity': 0.8 }));
  addOverlay({ id: 'measure-line', type: 'line', source: 'measure' }, () => ({ 'line-color': css('--mark'), 'line-width': 3, 'line-dasharray': [2, 1.5] }));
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
  $('measure-hint').textContent = mPoints.length ? 'Click to add more points, or drag one to adjust it' : 'Click the map to add points';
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
  if (!measuring) {
    closeDirections();
    closeReach();
    locate.close();
    popup?.remove();
    measuring = true;
    map.getCanvas().style.cursor = 'crosshair';
    updateMeasure();
  }
  showTool();
}
function stopMeasure() {
  if (!measuring) return;
  measuring = false;
  clearMeasure();
  map.getCanvas().style.cursor = '';
  showTool();
}
$('btn-measure').addEventListener('click', () => (view() === 'measure' ? stopMeasure() : startMeasure()));
$('measure-clear').addEventListener('click', clearMeasure);
$('measure-undo').addEventListener('click', () => { mMarkers.pop()?.remove(); mPoints.pop(); updateMeasure(); });
map.on('style.load', () => { if (mPoints.length) updateMeasure(); });

// ---------- saved places ----------
let places = store.get('saved', []);
let savedMarkers = [];

function renderSaved() {
  savedMarkers.forEach((m) => m.remove());
  savedMarkers = places.map((p) => {
    const mk = new maplibregl.Marker({ element: markEl('saved', '', { size: 28 }) }).setLngLat([p.lon, p.lat]).addTo(map);
    mk.getElement().title = p.name;
    mk.getElement().addEventListener('click', (e) => { e.stopPropagation(); placePopup({ lng: p.lon, lat: p.lat }, { title: p.name, kind: 'Saved place' }); });
    return mk;
  });
  const list = $('saved-list');
  list.innerHTML = '';
  $('saved-empty').hidden = places.length > 0;
  $('saved-count').textContent = places.length;
  $('saved-count').hidden = !places.length;
  $('saved-export').hidden = !places.length;
  for (const p of places) {
    const li = document.createElement('li');
    li.innerHTML = `
      <button class="go">${markSvg('saved', '', { size: 28 })}<span><strong>${esc(p.name)}</strong><small>${esc(osRef(p.lat, p.lon, 8) || fmtLL(p.lat, p.lon, 4))}</small></span></button>
      <button class="icon-btn" data-act="rename" title="Rename" aria-label="Rename ${esc(p.name)}"><svg class="f"><use href="#i-edit"/></svg></button>
      <button class="icon-btn" data-act="delete" title="Delete" aria-label="Delete ${esc(p.name)}"><svg class="f"><use href="#i-bin"/></svg></button>`;
    li.querySelector('.go').onclick = () => map.flyTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 14) });
    li.querySelector('[data-act=rename]').onclick = async () => {
      const n = await askName('Rename this place', p.name);
      if (n) { p.name = n; store.set('saved', places); renderSaved(); }
    };
    li.querySelector('[data-act=delete]').onclick = () => {
      const was = places;
      places = places.filter((x) => x !== p);
      store.set('saved', places);
      renderSaved();
      toast(`Deleted “${p.name}”`, { label: 'Undo', run: () => { places = was; store.set('saved', places); renderSaved(); } });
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
const MODE_DASH = { car: [1, 0], bike: [3, 1.5], foot: [0.1, 1.7] }; // one colour, so the line itself shows how you travel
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
const FIT = 44; // space to leave round a route or area when zooming to it
const fmtDist = (m) => `${fmtMetric(m)} (${fmtImperial(m)})`;
const stopShape = (i) => (i === 0 ? 'first' : i === dir.stops.length - 1 ? 'last' : 'via');
const placeLabel = (lat, lon, name) => name || (themes.state.details ? osRef(lat, lon, 8) || fmtLL(lat, lon, 4) : 'Spot on the map');

function renderStops() {
  const ol = $('dir-stops');
  ol.innerHTML = '';
  dir.stops.forEach((st, i) => {
    const li = document.createElement('li');
    const ph = i === 0 ? 'Where from?' : i === dir.stops.length - 1 ? 'Where to?' : 'Stop on the way';
    li.innerHTML = `
      ${markSvg(stopShape(i), letter(i))}
      <input type="search" autocomplete="off" spellcheck="false" placeholder="${ph}" aria-label="${esc(ph)}" value="${esc(st.label)}">
      ${dir.stops.length > 2 ? `<button class="icon-btn" data-act="remove" title="Remove stop" aria-label="Remove stop ${letter(i)}"><svg class="i"><use href="#i-close"/></svg></button>` : ''}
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
    const el = markEl(stopShape(i), letter(i));
    el.classList.add('drag');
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
  if (dir.open) { showTool(); return; }
  locate.close();
  stopMeasure();
  dir.open = true;
  popup?.remove();
  // Coming from "What can I get to?": start from the same place, the same way.
  const fromReach = reachState.open;
  if (fromReach) {
    if (reachState.ll && !dir.stops[0].ll) dir.stops[0] = { label: reachState.label, ll: reachState.ll };
    dir.mode = reachState.mode;
    closeReach();
  }
  showTool();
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
  dir.route = null;
  showTool();
  renderStopMarkers();
  drawRoute();
  if (lastResult && resultMarker) resultMarker.addTo(map);
}

function renderModes() {
  document.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === dir.mode)));
}

function drawRoute() {
  const data = { type: 'FeatureCollection', features: dir.route ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates: dir.route.coordinates }, properties: {} }] : [] };
  try {
    if (!map.getSource('route')) {
      map.addSource('route', { type: 'geojson', data });
      const before = map.getLayer('measure-casing') ? 'measure-casing' : undefined;
      const layout = { 'line-join': 'round', 'line-cap': 'round' };
      addOverlay({ id: 'route-casing', type: 'line', source: 'route', layout }, () => ({ 'line-color': css('--paper'), 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 6, 14, 11] }), before);
      addOverlay({ id: 'route-line', type: 'line', source: 'route', layout }, () => ({ 'line-color': css('--mark'), 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 3.5, 14, 6] }), before);
    } else {
      map.getSource('route').setData(data);
    }
    map.setPaintProperty('route-line', 'line-dasharray', MODE_DASH[dir.route?.mode || dir.mode]);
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
  const arrive = new Date(Date.now() + body.duration * 1000), end = pts[pts.length - 1].ll;
  const light = arrivalLight(arrive, end[1], end[0]);
  const usedIdx = dir.stops.map((s, i) => (s.ll ? i : -1)).filter((i) => i >= 0);
  summary.innerHTML = `
    <div class="figures"><strong>${fmtDuration(body.duration)}</strong><span>${fmtDist(body.distance)}</span></div>
    <p>Arrive about ${arrive.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${body.mode === 'car' ? ', without traffic' : ''}</p>
    ${light ? `<p class="warn">That’s ${light}</p>` : ''}
    ${body.legs.length > 1 ? `<ul class="legs">${body.legs.map((l, i) => `<li>${letter(usedIdx[i])} → ${letter(usedIdx[i + 1])}: ${fmtDuration(l.duration)} · ${fmtMetric(l.distance)}</li>`).join('')}</ul>` : ''}
    <a class="btn" target="_blank" href="${esc(sheetLink(pts))}" title="Printable route, grid references, bearings, backup route and key places">Print this route</a>`;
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
    map.fitBounds(b, { padding: FIT, maxZoom: 16 });
  }
}

$('btn-directions').addEventListener('click', () => (view() === 'dir' ? closeDirections() : openDirections()));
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
document.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => {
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
const badge = (c) => `<span class="badge" style="--c:var(--cat-${c.id})" aria-hidden="true"><svg viewBox="0 0 24 24"><path fill-rule="evenodd" d="${c.icon}"/></svg></span>`;
const shownCats = new Set(store.get('resources', []).filter((id) => catById.has(id)));
const resourceData = { type: 'FeatureCollection', features: [] };
let resourceSeq = 0;
const NO_RESOURCES = 'Not set up yet. In the app folder run: npm run setup-data -- --only=resources (no internet needed).';

/** In red light only the picture tells resources apart, so they are drawn big enough to read from further out. */
const resourceSize = () => (themes.current().id === 'red' ? ['interpolate', ['linear'], ['zoom'], 7, 0.65, 13, 1] : ['interpolate', ['linear'], ['zoom'], 7, 0.35, 12, 0.65, 15, 1]);
/** Dot and symbol in one picture, so that where places crowd together the top one stays readable. */
function drawResourceIcons() {
  const SIZE = 24, SCALE = 3, canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE * SCALE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  for (const c of CATEGORIES) {
    ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    ctx.lineWidth = 1.5;
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.beginPath(); ctx.arc(12, 12, 10.5, 0, 7);
    ctx.fillStyle = css(`--cat-${c.id}`); ctx.fill();
    ctx.strokeStyle = css('--paper'); ctx.stroke();
    ctx.translate(12, 12); ctx.scale(0.66, 0.66); ctx.translate(-12, -12);
    ctx.fillStyle = css('--on-cat'); ctx.fill(new Path2D(c.icon), 'evenodd');
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height), id = `resource-${c.id}`;
    if (map.hasImage(id)) map.updateImage(id, img); else map.addImage(id, img, { pixelRatio: SCALE });
  }
}
function drawResources() {
  try {
    if (map.getSource('resources')) { map.getSource('resources').setData(resourceData); return; }
    map.addSource('resources', { type: 'geojson', data: resourceData });
    drawResourceIcons();
    addOverlay({ id: 'resources-dot', type: 'symbol', source: 'resources', layout: { 'icon-image': ['concat', 'resource-', ['get', 'cat']], 'icon-size': resourceSize(), 'icon-allow-overlap': true, 'icon-ignore-placement': true } }, () => ({}));
  } catch { /* style still loading — redrawn on style.load */ }
}

async function updateResources() {
  const mine = ++resourceSeq;
  const hint = $('key-hint');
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
    return { type: 'Feature', geometry: { type: 'Point', coordinates: [r.lon, r.lat] }, properties: r };
  });
  drawResources();
  const hidden = body.tooMany.map((id) => catById.get(id).label.toLowerCase());
  const msg = body.error || (hidden.length ? `Zoom in to see ${hidden.join(', ')}` : '');
  if (msg && msg !== hint.textContent) toast(msg);
  hint.textContent = msg;
}

function renderKey() {
  $('key').querySelectorAll('[data-cat]').forEach((b) => b.setAttribute('aria-pressed', String(shownCats.has(b.dataset.cat))));
  $('near-now').textContent = shownCats.size;
  $('near-now').hidden = !shownCats.size;
}
$('key').innerHTML = CATEGORIES.map((c) => `<button data-cat="${c.id}" title="Show ${c.label.toLowerCase()} on the map">${badge(c)}<span>${c.label}</span><i class="tick"></i></button>`).join('');
$('key').addEventListener('click', (e) => {
  const id = e.target.closest('[data-cat]')?.dataset.cat;
  if (!id) return;
  if (!shownCats.delete(id)) shownCats.add(id);
  store.set('resources', [...shownCats]);
  renderKey();
  updateResources();
});
renderKey();
map.on('moveend', () => { if (shownCats.size) updateResources(); });

// ---------- what can I get to? ----------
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
      addOverlay({ id: 'reach-fill', type: 'fill', source: 'reach' }, () => ({ 'fill-color': css('--mark'), 'fill-opacity': themes.current().dark ? 0.16 : 0.13, 'fill-antialias': false }), before);
      addOverlay({ id: 'reach-line', type: 'line', source: 'reach' }, () => ({ 'line-color': css('--mark'), 'line-width': 1.5, 'line-opacity': 0.85 }), before);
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
      map.flyTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 15), offset: [0, 90] }); // room for its popup above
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
    summary.textContent = 'Choose a start, or click the map, to see how far you can get.';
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
  const list = shades.length > 1 ? `${shades.slice(0, -1).join(', ')} and ${shades.at(-1)}, strongest first` : shades[0];
  summary.textContent = `Shading shows ${list}${reachState.mode === 'car' ? ', without traffic' : ''}. Some places may have closed.`;
  if (fit) {
    const b = new maplibregl.LngLatBounds();
    body.areas[0].coordinates.forEach((poly) => poly[0].forEach((c) => b.extend(c)));
    if (b.isEmpty()) return;
    map.fitBounds(b, { padding: FIT, maxZoom: 16 });
  }
}

function setReachOrigin({ label, ll }, opts = { fit: true }) {
  Object.assign(reachState, { label, ll });
  $('reach-q').value = label;
  reachState.marker?.remove();
  const el = markEl('first');
  el.classList.add('drag');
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
    closeDirections();
    stopMeasure();
    popup?.remove();
    reachState.open = true;
    renderReachControls();
  }
  showTool();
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
  drawReach();
  renderReachList();
  showTool();
}

suggest($('reach-q'), $('reach-results'), (r) => setReachOrigin({ label: r.name, ll: [r.lon, r.lat] }));
$('reach-q').addEventListener('input', () => {
  if ($('reach-q').value) return;
  reachState.ll = null; reachState.label = '';
  reachState.marker?.remove();
  updateReach();
});
$('btn-reach').addEventListener('click', () => (view() === 'reach' ? closeReach() : openReach()));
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
  map, Marker: maplibregl.Marker, LngLatBounds: maplibregl.LngLatBounds, $, esc, store, suggest, placePopup, placeLabel, fmtMetric, addOverlay, css, FIT,
  describe: (lat, lon) => osRef(lat, lon, 8) || fmtLL(lat, lon, 4),
  onOpen: () => {
    closeDirections();
    closeReach();
    stopMeasure();
    popup?.remove();
  },
  onChange: showTool,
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
  if (needsLocation) toast('Press the location button (top right) to use where you are, or type a start');
}

// ---------- keyboard shortcuts ----------
const KEYS = {
  '/': () => { while (view() !== 'home') closeTool(); setDock(true); q.focus(); q.select(); },
  w: () => $('btn-locate').click(), d: () => $('btn-directions').click(), t: () => $('btn-reach').click(), m: () => $('btn-measure').click(),
  s: () => $('btn-saved').click(), r: () => $('btn-near').click(), l: () => $('btn-light').click(), n: dayNight, h: () => setDock(document.body.dataset.dock === 'hidden'),
  g: () => { setDetails(!themes.state.details); toast(`Map details ${themes.state.details ? 'on' : 'off'}`); },
  escape: closeTool,
};
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey || $('ask').open) return;
  const run = KEYS[e.key.toLowerCase()];
  if (run) { e.preventDefault(); run(); }
});
