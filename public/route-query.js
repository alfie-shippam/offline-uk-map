// Understands route requests typed into the search box, e.g.
//   "SW1A 1AA to BA1 1AA"            "walk from Bath Abbey to BA2 4BA"
//   "Oxford to Bath via Swindon"     "cycle York -> Harrogate then Ripon"
//   "directions to Cardiff"          "how do I get from here to EH1 1YZ by car"
//   "SW1A 1AA BA1 1AA"               (two or more full postcodes on their own)
// Returns null for ordinary searches, else { mode: 'car'|'bike'|'foot'|null, stops: [string|null, ...] }
// where a null stop means "not given" (left for the user to fill in) and 'here' means the user's location.

const MODE = {
  walk: 'foot', walking: 'foot', hike: 'foot', hiking: 'foot', stroll: 'foot', foot: 'foot',
  cycle: 'bike', cycling: 'bike', bike: 'bike', biking: 'bike', bicycle: 'bike', ride: 'bike', cycleway: 'bike',
  drive: 'car', driving: 'car', car: 'car',
};
// Words that may lead a request and carry no place information.
const FILLER = new Set(('please show give get find plan me the a an my i want need how do can could would should we ' +
  'go going travel travelling traveling head route routes directions direction way journey trip navigate take what is ' +
  'fastest quickest best shortest path').split(' '));
const HERE = /^(?:here|my location|current location|my position|where i am|me)$/i;
const POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/gi;

const clean = (s) => s.replace(/^[\s,;:]+|[\s,;:]+$/g, '').replace(/^(?:the)\s+/i, '');

export function parseRouteQuery(raw) {
  let s = String(raw || '').replace(/\s+/g, ' ').trim().replace(/[?.!]+$/, '');
  if (s.length < 4) return null;

  // Two or more full postcodes and nothing else: "SW1A1AA BA1 1AA".
  const pcs = s.match(POSTCODE);
  if (pcs && pcs.length >= 2 && !s.replace(POSTCODE, '').replace(/[\s,;>→-]|\bto\b/gi, '')) {
    return { mode: null, stops: pcs.map((p) => p.toUpperCase().replace(/\s+/g, '').replace(/(\d[A-Z]{2})$/, ' $1')) };
  }

  let mode = null, lead = false;
  // Trailing mode: "... by car", "... on foot", "... walking".
  const tail = s.match(/\s+(?:by (car|bike|bicycle|foot)|on (foot|a bike|bike)|(walking|cycling|driving))$/i);
  if (tail) { mode = MODE[(tail[1] || tail[2] || tail[3]).toLowerCase().replace('a ', '')]; s = s.slice(0, tail.index); }

  // Leading filler and mode words: "walking directions from ...", "how do I get to ...".
  for (;;) {
    const m = s.match(/^([a-z]+)\b[\s,]*/i);
    if (!m) break;
    const w = m[1].toLowerCase();
    if (MODE[w]) mode = mode || MODE[w];
    else if (!FILLER.has(w)) break;
    lead = true;
    s = s.slice(m[0].length);
  }

  const fromMatch = s.match(/^from\s+/i);
  if (fromMatch) s = s.slice(fromMatch[0].length);
  else if (/^to\s+/i.test(s)) { s = s.replace(/^to\s+/i, ''); s = `\u0000 to ${s}`; } // destination only
  else if (!lead && !/\s(?:to|via|then)\s|→|->|=>/i.test(s)) return null;

  // "A to C via B and D" -> A, B, D, C
  const [main, ...viaParts] = s.split(/\s+via\s+/i);
  const vias = viaParts.join(' and ').split(/\s*,\s*|\s+and\s+|\s+then\s+/i);
  const parts = main.split(/\s*(?:→|->|=>)\s*|\s+(?:and\s+)?(?:then\s+)?(?:on\s+)?to\s+|\s*,?\s+then\s+/i);
  if (parts.length < 2) return null;
  const stops = [...parts.slice(0, -1), ...(viaParts.length ? vias : []), parts[parts.length - 1]].map(clean);
  stops[0] = stops[0] === "\u0000" ? null : stops[0];
  if (stops.length > 25 || stops.slice(1).some((p) => !p || p.length < 2) || (stops[0] !== null && stops[0].length < 2)) return null;
  return { mode, stops: stops.map((p) => (p && HERE.test(p) ? 'here' : p)) };
}
