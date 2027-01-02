// The "Where am I?" panel: from what you can see, or from compass bearings.
import { SIGHTS, DISTANCES, RADII, sightFor } from './sights.js';
import { resect, BEARING_ERROR } from './resection.js';
import { markSvg, markEl } from './marks.js';

const EMPTY = { type: 'FeatureCollection', features: [] };
const feature = (type, coordinates, properties = {}) => ({ type: 'Feature', geometry: { type, coordinates }, properties });

/** Everything it needs from the app is passed in. Returns { open, close, isOpen, click }. */
export function createLocate({ map, Marker, LngLatBounds, $, esc, store, suggest, placePopup, placeLabel, describe, fmtMetric, addOverlay, css, FIT, onOpen, onChange }) {
  const sightById = new Map(SIGHTS.map((s) => [s.id, s]));
  const st = {
    open: false, tab: store.get('locateTab', 'see'), radius: store.get('locateRadius', 5),
    centre: null, clues: [], marks: [{ label: '', ll: null, bearing: '' }, { label: '', ll: null, bearing: '' }],
    data: EMPTY, markers: [], centreMarker: null, seq: 0, timer: 0,
  };

  // ---------- map drawing ----------
  function draw() {
    try {
      if (map.getSource('locate')) { map.getSource('locate').setData(st.data); return; }
      map.addSource('locate', { type: 'geojson', data: st.data });
      const add = (id, type, role, paint) => addOverlay({ id, type, source: 'locate', filter: ['==', ['get', 'role'], role] }, paint);
      add('locate-area', 'line', 'search', () => ({ 'line-color': css('--mark'), 'line-width': 1.5, 'line-dasharray': [4, 3] }));
      add('locate-fill', 'fill', 'match', () => ({ 'fill-color': css('--mark'), 'fill-opacity': 0.28 }));
      add('locate-edge', 'line', 'match', () => ({ 'line-color': css('--mark'), 'line-width': 2 }));
      add('locate-sight', 'line', 'sightline', () => ({ 'line-color': css('--mark'), 'line-width': 2, 'line-dasharray': [2, 1.5] }));
    } catch { /* style still loading — redrawn on style.load */ }
  }
  map.on('style.load', () => { if (st.open) draw(); });

  function setMap(features, pins = []) {
    st.data = { type: 'FeatureCollection', features };
    draw();
    st.markers.forEach((m) => m.remove());
    st.markers = pins.map(({ ll, text, title, landmark }) => {
      const el = markEl(landmark ? 'via' : 'last', text);
      el.title = title;
      el.addEventListener('click', (e) => { e.stopPropagation(); placePopup({ lng: ll[0], lat: ll[1] }, { title }); });
      return new Marker({ element: el }).setLngLat(ll).addTo(map);
    });
  }

  function fit(points) {
    if (!points.length) return;
    const b = new LngLatBounds();
    points.forEach((p) => b.extend(p));
    map.resize(); // the panel may have grown or shrunk
    map.fitBounds(b, { padding: FIT, maxZoom: 15 });
  }

  const circle = () => Array.from({ length: 65 }, (_, i) => {
    const a = (i / 64) * 2 * Math.PI, km = st.radius;
    return [st.centre[0] + (km * Math.cos(a)) / (111.195 * Math.cos((st.centre[1] * Math.PI) / 180)), st.centre[1] + (km * Math.sin(a)) / 111.195];
  });

  function showCentre() {
    st.centreMarker?.remove();
    st.centreMarker = null;
    if (!st.open || st.tab !== 'see') return;
    const el = markEl('centre');
    el.classList.add('drag');
    el.title = 'Middle of the search area — drag to move';
    st.centreMarker = new Marker({ element: el, draggable: true }).setLngLat(st.centre).addTo(map);
    el.addEventListener('click', (e) => e.stopPropagation());
    st.centreMarker.on('dragend', () => {
      const p = st.centreMarker.getLngLat();
      setCentre([p.lng, p.lat], placeLabel(p.lat, p.lng), false);
    });
  }

  function setCentre(ll, label, zoom = true) {
    st.centre = ll;
    $('locate-q').value = label;
    showCentre();
    setMap([feature('LineString', circle(), { role: 'search' })]);
    if (zoom) fit(circle());
    search();
  }

  // ---------- what you can see ----------
  const clueName = (c) => c.name || sightById.get(c.sight).label;

  function renderClues() {
    $('locate-clues').innerHTML = st.clues.map((c, i) => `<li>
      <span class="what">${c.name ? `Sign: “${esc(c.name)}”` : esc(clueName(c))}</span>
      <select data-i="${i}" aria-label="How far away is: ${esc(clueName(c))}">${DISTANCES.map(([id, label]) => `<option value="${id}"${id === c.distance ? ' selected' : ''}>${label}</option>`).join('')}</select>
      <button class="icon-btn" data-remove="${i}" title="Remove" aria-label="Remove ${esc(clueName(c))}"><svg class="i"><use href="#i-close"/></svg></button></li>`).join('');
    const used = new Set(st.clues.map((c) => c.sight));
    $('locate-chips').innerHTML = SIGHTS.filter((s) => !used.has(s.id)).map((s) => `<button data-sight="${s.id}">${s.label}</button>`).join('');
  }

  function addClue(clue) {
    if (st.clues.length >= 12 || st.clues.some((c) => c.sight === clue.sight && c.name === clue.name)) return;
    st.clues.push({ ...clue, distance: 'near' });
    renderClues();
    search();
  }

  // Wait a moment, so that adding several things quickly makes one search.
  function search() {
    clearTimeout(st.timer);
    const mine = ++st.seq;
    st.timer = setTimeout(() => runSearch(mine), 250);
  }

  async function runSearch(mine) {
    const out = $('locate-result');
    if (!st.clues.length) {
      setMap([feature('LineString', circle(), { role: 'search' })]);
      out.innerHTML = '<p class="hint">Set the area you think you’re in, then add things you can see. Three or more usually narrow it down well.</p>';
      return;
    }
    out.innerHTML = '<p class="hint">Searching…</p>';
    let res, body;
    try {
      res = await fetch(`/api/locate?${new URLSearchParams({ point: st.centre.map((v) => v.toFixed(6)).join(','), radius: st.radius, clues: JSON.stringify(st.clues) })}`);
      body = await res.json();
    } catch { body = { error: 'Could not reach the map server — is it still running?' }; }
    if (mine !== st.seq || !st.open || st.tab !== 'see') return;
    if (!res?.ok) { out.innerHTML = `<p class="error">${esc(body.error)}</p>`; return; }

    const missing = st.clues.filter((_, i) => !body.found[i]).map((c) => `“${clueName(c)}”`);
    setMap([
      feature('LineString', circle(), { role: 'search' }),
      feature('MultiPolygon', body.areas, { role: 'match' }),
    ], body.spots.map((s, i) => ({ ll: [s.lon, s.lat], text: String(i + 1), title: body.full ? `Possible position ${i + 1}` : `Near match ${i + 1}` })));
    const share = body.share * 100;
    if (matchMedia('(max-width: 760px)').matches) setTimeout(() => { if (mine === st.seq && st.open) fit(body.spots.length ? body.spots.map((s) => [s.lon, s.lat]) : circle()); }); // the panel has grown
    const wide = share > 2 || body.patches > 8;
    const head = body.full
      ? `<p><strong>${body.patches === 1 ? '1 area matches' : `${body.patches.toLocaleString()} areas match`} everything</strong> (${share < 0.1 ? 'under 0.1' : share.toFixed(share < 10 ? 1 : 0)}% of the search area). You could be anywhere in the shading; the numbers are examples.${wide ? ' Add another clue to narrow it down: a road number or street name helps most.' : ''}</p>`
      : `<p><strong>Nowhere matches everything.</strong> ${body.spots.length ? 'These come closest.' : ''} ${missing.length ? `Not on the map in this area: ${esc(missing.join(', '))}.` : 'Something may be further away than it looks, or missing from the map.'} You could also widen the area.</p>`;
    out.innerHTML = `${head}<ol class="spots">${body.spots.map((s, i) => `<li><button data-spot="${i}">${markSvg('last', i + 1)}<span><strong>${esc(describe(s.lat, s.lon))}</strong>
      <small>${s.clues.map((c, k) => `<span class="${c.ok ? '' : 'off'}">${c.ok ? '' : '✕ '}${esc(clueName(st.clues[k]))} ${c.metres === null ? 'not found' : c.metres < 50 ? 'here' : fmtMetric(Math.round(c.metres / 10) * 10)}</span>`).join(' · ')}</small></span></button></li>`).join('')}</ol>`;
    out.querySelectorAll('[data-spot]').forEach((b) => b.addEventListener('click', () => {
      const s = body.spots[+b.dataset.spot];
      fit([[s.lon - 0.004, s.lat - 0.002], [s.lon + 0.004, s.lat + 0.002]]);
      placePopup({ lng: s.lon, lat: s.lat }, { title: `${body.full ? 'Possible position' : 'Near match'} ${+b.dataset.spot + 1}` });
    }));
  }

  // ---------- compass bearings ----------
  function renderMarks() {
    const ol = $('locate-marks');
    ol.innerHTML = '';
    st.marks.forEach((m, i) => {
      const li = document.createElement('li');
      li.innerHTML = `${markSvg('via', i + 1)}
        <input class="lm" type="search" autocomplete="off" spellcheck="false" placeholder="Click a landmark" aria-label="Landmark ${i + 1}" value="${esc(m.label)}">
        <input class="deg" type="number" min="0" max="360" step="1" inputmode="numeric" placeholder="°" aria-label="Bearing to landmark ${i + 1}, in degrees" value="${esc(m.bearing)}">
        ${st.marks.length > 2 ? `<button class="icon-btn" title="Remove" aria-label="Remove landmark ${i + 1}"><svg class="i"><use href="#i-close"/></svg></button>` : ''}
        <ul class="results" role="listbox" hidden></ul>`;
      const name = li.querySelector('.lm');
      suggest(name, li.querySelector('.results'), (r) => setMark(i, r.name, [r.lon, r.lat]));
      name.addEventListener('input', () => { if (!name.value) { m.ll = null; m.label = ''; solve(); } });
      li.querySelector('.deg').addEventListener('input', (e) => { m.bearing = e.target.value; solve(); });
      li.querySelector('.icon-btn')?.addEventListener('click', () => { st.marks.splice(i, 1); renderMarks(); solve(); });
      ol.append(li);
    });
    $('locate-add').hidden = st.marks.length >= 6;
  }

  function setMark(i, label, ll) {
    Object.assign(st.marks[i], { label, ll });
    renderMarks();
    $('locate-marks').children[i].querySelector('.deg').focus();
    solve();
  }

  function solve() {
    const out = $('locate-result');
    const placed = st.marks.map((m, i) => ({ ...m, i })).filter((m) => m.ll);
    const ready = placed.filter((m) => m.bearing !== '' && +m.bearing >= 0 && +m.bearing <= 360);
    const pins = placed.map((m) => ({ ll: m.ll, text: String(m.i + 1), title: m.label, landmark: true }));
    const wrong = placed.find((m) => m.bearing !== '' && !ready.includes(m));
    if (wrong) {
      setMap([], pins);
      out.innerHTML = `<p class="error">Bearing ${wrong.i + 1} needs to be between 0 and 360°.</p>`;
      return;
    }
    if (ready.length < 2) {
      setMap([], pins);
      out.innerHTML = '<p class="hint">Point your compass at something you can also find on the map, such as a hilltop, church or mast, and enter the bearing. Do this for at least two landmarks, ideally about 90° apart. A third helps to show up mistakes.</p>';
      return;
    }
    const fix = resect(ready.map((m) => ({ lon: m.ll[0], lat: m.ll[1], bearing: +m.bearing })));
    if (fix.error) { setMap([], pins); out.innerHTML = `<p class="error">${esc(fix.error)}</p>`; return; }
    const here = [fix.lon, fix.lat];
    setMap([
      feature('MultiPolygon', [[fix.area]], { role: 'match' }),
      ...ready.map((m) => feature('LineString', [m.ll, here], { role: 'sightline' })),
    ], [...pins, { ll: here, text: '●', title: 'Your likely position' }]);
    fit([here, ...ready.map((m) => m.ll)]);
    out.innerHTML = `<p>You’re probably at<br><strong class="fix">${esc(describe(fix.lat, fix.lon))}</strong><br>or within about ${fmtMetric(Math.max(50, Math.round(fix.radius / 50) * 50))} of it, in the shaded area.</p>
      ${fix.agree ? '' : '<p class="error">The bearings don’t agree, so at least one is wrong. Don’t rely on this position until you have checked each landmark and bearing.</p>'}
      <button class="btn" id="locate-go">Show on map</button>
      ${ready.length === 2 ? '<p class="hint">Two bearings can’t show up a mistake. Add a third if you can.</p>' : ''}
      <p class="hint">Allows for about ${BEARING_ERROR}° of error in each bearing, including the small gap between a compass and the map’s north. Keep the compass away from metal, phones and cars.</p>`;
    $('locate-go').addEventListener('click', () => placePopup({ lng: fix.lon, lat: fix.lat }, { title: 'Your likely position' }));
  }

  // ---------- panel ----------
  function showTab(tab) {
    st.tab = tab;
    st.seq++;
    clearTimeout(st.timer);
    store.set('locateTab', tab);
    document.querySelectorAll('[data-ltab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.ltab === tab)));
    $('locate-see').hidden = tab !== 'see';
    $('locate-bearings').hidden = tab !== 'bearings';
    showCentre();
    if (tab === 'see') { renderClues(); setMap([feature('LineString', circle(), { role: 'search' })]); search(); } else { renderMarks(); solve(); }
  }

  function renderRadius() {
    $('locate-radius').innerHTML = RADII.map((r) => `<button role="radio" data-km="${r}" aria-checked="${r === st.radius}">${r} km</button>`).join('');
  }

  function open() {
    if (st.open) { onChange(); return; }
    onOpen();
    st.open = true;
    onChange();
    const c = map.getCenter();
    // Keep the earlier search area if it is still on screen.
    if (!st.centre || !map.getBounds().contains(st.centre)) { st.centre = [c.lng, c.lat]; $('locate-q').value = 'Middle of the map'; }
    renderRadius();
    showTab(st.tab);
    if (st.tab === 'see') fit(circle());
  }

  function close() {
    if (!st.open) return;
    st.open = false;
    st.seq++;
    clearTimeout(st.timer);
    showCentre();
    setMap([]);
    onChange();
  }

  /** Map click: returns true if it was used to place a landmark. */
  function click(ll, label) {
    if (!st.open || st.tab !== 'bearings') return false;
    const i = st.marks.findIndex((m) => !m.ll);
    if (i < 0) return false;
    setMark(i, label, ll);
    return true;
  }

  document.querySelectorAll('[data-ltab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.ltab)));
  $('btn-locate').addEventListener('click', () => (st.open && !$('locate-panel').hidden ? close() : open()));
  $('locate-radius').addEventListener('click', (e) => {
    const km = +e.target.closest('[data-km]')?.dataset.km;
    if (!km) return;
    st.radius = km;
    store.set('locateRadius', km);
    renderRadius();
    setCentre(st.centre, $('locate-q').value);
  });
  suggest($('locate-q'), $('locate-results'), (r) => setCentre([r.lon, r.lat], r.name));
  $('locate-chips').addEventListener('click', (e) => { const id = e.target.closest('[data-sight]')?.dataset.sight; if (id) addClue({ sight: id }); });
  $('locate-clues').addEventListener('change', (e) => { st.clues[+e.target.dataset.i].distance = e.target.value; search(); });
  $('locate-clues').addEventListener('click', (e) => {
    const i = e.target.closest('[data-remove]')?.dataset.remove;
    if (i === undefined) return;
    st.clues.splice(+i, 1);
    renderClues();
    search();
  });
  $('locate-sign').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('locate-text'), text = input.value.trim();
    if (!/[\p{L}\p{N}]/u.test(text)) return;
    const sight = sightFor(text);
    addClue(sight ? { sight: sight.id } : { name: text });
    input.value = '';
  });
  $('locate-add').addEventListener('click', () => { st.marks.push({ label: '', ll: null, bearing: '' }); renderMarks(); solve(); });

  return { open, close, isOpen: () => st.open, click };
}
