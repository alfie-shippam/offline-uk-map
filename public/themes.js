// Themes, chosen by the light you are in. Interface colours are in styles.css under [data-theme];
// map colours are here. theme-boot.js picks the theme before the page is drawn.
import { isNight } from './sun.js';

// Few colours, so the map stays quiet: motorways blue, A roads sand, everything else plain.
export const THEMES = [
  { id: 'survey', name: 'Day', when: 'For everyday use', dark: false, icons: 'light', map: {
    land: '#f8f7f3', urban: '#f1efea', farm: '#f8f8f0', wood: '#d9e8cd', grass: '#e7f0dc', sand: '#f5efd9', water: '#bfdfec', building: '#e3ded7', site: '#f3f0ec',
    casing: '#d3cec5', far: '#e6dcc2', minor: '#ffffff', thin: '#e3dfd7', yellow: '#ffffff', b: '#fbf0d2', a: '#f6dfa6', primary: '#f2d08a', motorway: '#86b2d3', rail: '#a5a8a8', border: '#9a9da3',
    label: '#252b2e', soft: '#5f686c', halo: '#ffffff', waterLabel: '#1f6690', grid: '#3f97c6' } },
  { id: 'sunlight', name: 'Sunlight', when: 'Easier to read in bright sun', dark: false, icons: 'light', tint: 'grey', map: {
    land: '#ffffff', urban: '#f4f4f4', farm: '#ffffff', wood: '#dfe8d8', grass: '#eef3ea', sand: '#f5f2e6', water: '#a9d3ea', building: '#c4c4c4', site: '#f1f1f1',
    casing: '#7d7d7d', far: '#ffffff', minor: '#ffffff', yellow: '#c9c9c9', b: '#a3a3a3', a: '#6e6e6e', primary: '#3c3c3c', motorway: '#000000', rail: '#000000', border: '#000000',
    thin: '#c4c4c4', label: '#000000', soft: '#222222', halo: '#ffffff', waterLabel: '#003a5c', grid: '#1d6fa0' } },
  { id: 'dusk', name: 'Dusk', when: 'For evenings and dim rooms', dark: true, icons: 'dark', map: {
    land: '#23292e', urban: '#2a3136', farm: '#252c2f', wood: '#25382d', grass: '#28352f', sand: '#38362c', water: '#163548', building: '#363e44', site: '#2d3237',
    casing: '#1b2024', minor: '#414a51', yellow: '#4b555c', b: '#5d5a4f', a: '#74694f', primary: '#877753', motorway: '#5585a8', rail: '#77828a', border: '#8a939a',
    label: '#eef1f2', soft: '#b3bdc2', halo: '#1a1f23', waterLabel: '#7fb6d6', grid: '#4f9cc4' } },
  { id: 'blackout', name: 'Blackout', when: 'Saves battery, gives off little light', dark: true, icons: 'dark', tint: 'dim', map: {
    land: '#000000', urban: '#070707', farm: '#000000', wood: '#071109', grass: '#040a05', sand: '#0c0a04', water: '#06202e', building: '#141414', site: '#0a0a0a',
    casing: '#000000', minor: '#222222', yellow: '#2a2a2a', b: '#302d24', a: '#3d3726', primary: '#4a4129', motorway: '#244d6b', rail: '#4a4a4a', border: '#5a5a5a',
    label: '#a8a8a8', soft: '#7d7d7d', halo: '#000000', waterLabel: '#4d7d98', grid: '#1e4a61' } },
  // Red light barely affects eyes that have adapted to the dark, so this one uses no green or blue at all.
  { id: 'red', name: 'Red light', when: 'Helps your eyes stay used to the dark', dark: true, icons: 'dark', tint: 'red', map: {
    land: '#000000', urban: '#0c0000', farm: '#000000', wood: '#1a0000', grass: '#100000', sand: '#140000', water: '#380000', building: '#240000', site: '#100000',
    casing: '#000000', minor: '#420000', yellow: '#580000', b: '#6a0000', a: '#7a0000', primary: '#8a0000', motorway: '#a00000', rail: '#660000', border: '#880000',
    label: '#ff0000', soft: '#d60000', halo: '#000000', waterLabel: '#c00000', grid: '#5c0000' } },
];
const byId = (id) => THEMES.find((t) => t.id === id) ?? THEMES[0];

/** Colour of a CSS variable in the theme now showing. */
export const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** Keeps track of which theme should show. place() gives [lat, lon] for sunset times; onChange runs when the theme changes. */
export function createThemes({ save, place, onChange }) {
  const st = window.ukmapTheme;
  const device = matchMedia('(prefers-color-scheme: dark)');
  const wantsDark = () => (st.auto === 'device' ? device.matches : st.auto === 'sun' ? isNight(new Date(), ...place()) : byId(st.now).dark);

  function apply() {
    document.documentElement.dataset.theme = st.now;
    document.documentElement.toggleAttribute('data-details', st.details);
    document.documentElement.style.setProperty('--lum', st.lum);
    document.querySelector('meta[name=theme-color]').content = css('--paper');
    save(st);
  }
  function show(id) {
    const changed = id !== st.now;
    st.now = id;
    apply();
    if (changed) onChange();
  }
  const refresh = () => { const id = wantsDark() ? st.night : st.day; if (id !== st.now) show(id); };
  device.addEventListener('change', refresh);
  document.addEventListener('visibilitychange', refresh);
  setInterval(refresh, 30000);

  return {
    state: st,
    current: () => byId(st.now),
    refresh,
    apply,
    /** Choosing a day theme at night (or the other way round) is a clear request, so it stops automatic switching. */
    pick(id) {
      const t = byId(id);
      if (st.auto !== 'off' && wantsDark() !== t.dark) st.auto = 'off';
      st[t.dark ? 'night' : 'day'] = id;
      show(id);
    },
    toggle() { this.pick(byId(st.now).dark ? st.day : st.night); },
    setAuto(mode) { st.auto = mode; save(st); refresh(); },
    setLum(v) { st.lum = v; apply(); },
    describe() {
      const day = byId(st.day).name, night = byId(st.night).name;
      if (st.auto === 'off') return `Stays on ${byId(st.now).name} until you change it.`;
      return st.auto === 'sun' ? `${day} by day, ${night} from sunset to sunrise.` : `${day}, or ${night} when this device is in dark mode.`;
    },
  };
}
