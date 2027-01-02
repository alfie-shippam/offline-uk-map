// Everything you put on the map uses orienteering symbols in one overprint colour: a triangle where you
// start, circles on the way, a double circle where you finish. Colours are CSS variables, so they follow the theme.
const svg = (body, { size = 34, cls = '', label = '' } = {}) =>
  `<svg class="mark ${cls}" viewBox="0 0 34 34" width="${size}" height="${size}" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'}>${body}</svg>`;
const letter = (t, y = 21.6) => (t ? `<text x="17" y="${y}">${t}</text>` : '');

const SHAPES = {
  first: (t) => `<path class="body" d="M17 2.5 32.2 28.5H1.8Z"/>${letter(t, 25)}`,
  via: (t) => `<circle class="body" cx="17" cy="17" r="13"/>${letter(t)}`,
  last: (t) => `<circle class="body" cx="17" cy="17" r="15"/><circle class="ring" cx="17" cy="17" r="10.5"/>${letter(t)}`,
  // Open in the middle, so you can still see the place it marks.
  place: () => '<circle class="halo" cx="17" cy="17" r="13"/><circle class="ring" cx="17" cy="17" r="13"/><circle class="dot" cx="17" cy="17" r="2.5"/>',
  // An orienteering kite.
  saved: () => '<path class="kite-a" d="M7 7h20v20H7Z"/><path class="kite-b" d="M27 7v20H7Z"/><path class="frame" d="M7 7h20v20H7Z"/>',
  centre: () => '<circle class="hit" cx="17" cy="17" r="16"/><path class="halo" d="M17 5v24M5 17h24"/><path class="ring" d="M17 5v24M5 17h24"/>',
};
export const markSvg = (shape, text = '', opts) => svg(SHAPES[shape](text), opts);

/** As an element, for map markers. */
export function markEl(shape, text, opts) {
  const el = document.createElement('div');
  el.className = 'marker';
  el.innerHTML = markSvg(shape, text, opts);
  return el;
}
