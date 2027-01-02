// Runs before the page is drawn, so the screen never flashes the wrong theme (a white flash costs
// you your night vision). Plain script, not a module, because modules run too late for that.
(() => {
  const read = (k) => { try { return JSON.parse(localStorage.getItem(`ukmap.${k}`)); } catch { return null; } };
  const st = { auto: 'device', day: 'survey', night: 'dusk', now: null, lum: 1, details: false, ...read('theme') };
  // Carry over the map style chosen in older versions.
  const old = { light: 'survey', white: 'sunlight', grayscale: 'sunlight', dark: 'dusk', black: 'blackout' }[read('flavor')];
  if (!read('theme') && old) {
    st.auto = 'off'; st.now = old;
    st[old === 'survey' || old === 'sunlight' ? 'day' : 'night'] = old;
  }
  if (st.auto === 'device') st.now = matchMedia('(prefers-color-scheme: dark)').matches ? st.night : st.day;
  st.now ??= st.day;
  window.ukmapTheme = st;
  document.documentElement.dataset.theme = st.now;
  document.documentElement.toggleAttribute('data-details', st.details);
  document.documentElement.style.setProperty('--lum', st.lum);
})();
