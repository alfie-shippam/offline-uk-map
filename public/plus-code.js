// Plus Codes (Open Location Code): short location codes worked out by formula, so they need no
// internet and no lookup table. Spec: https://github.com/google/open-location-code
// Shared by the browser app and the Node server.

const DIGITS = '23456789CFGHJMPQRVWX';
const PAIR_STEPS = [20, 1, 0.05, 0.0025, 0.000125]; // degrees covered by each pair of digits
// Whole numbers avoid rounding trouble: units of the smallest cell a 15-digit code can describe.
const LAT_UNITS = 8000 * 5 ** 5, LON_UNITS = 8000 * 4 ** 5;

// Rounds down, but not when -526172160 came out as -526172160.0000001.
const units = (v) => Math.floor(Math.round(v * 1e6) / 1e6);

/** Plus Code for a WGS84 position. 10 digits is a cell of 1/8000 degree: about 14 m by 8 m in the UK. */
export function plusCode(lat, lon, length = 10) {
  let y = units(lat * LAT_UNITS) + 90 * LAT_UNITS;
  let x = units(lon * LON_UNITS) + 180 * LON_UNITS;
  y = Math.min(Math.max(y, 0), 180 * LAT_UNITS - 1);
  const turn = 360 * LON_UNITS;
  x = ((x % turn) + turn) % turn;
  let code = '';
  for (let i = 0; i < 5; i++) {
    const dy = y % 5, dx = x % 4; // finest digits first: five grid digits...
    code = DIGITS[dy * 4 + dx] + code;
    y = Math.floor(y / 5); x = Math.floor(x / 4);
  }
  for (let i = 0; i < 5; i++) { // ...then five pairs
    code = DIGITS[y % 20] + DIGITS[x % 20] + code;
    y = Math.floor(y / 20); x = Math.floor(x / 20);
  }
  code = code.slice(0, Math.min(length, 15));
  return `${code.slice(0, 8).padEnd(8, '0')}+${code.slice(8)}`;
}

/** Full code -> { lat, lon, length, latSize, lonSize } (centre and size of its cell), or null if it isn't one. */
export function parsePlusCode(text) {
  const m = String(text).trim().toUpperCase().match(/^([2-9CFGHJMPQRVWX]{2,8})(0*)\+([2-9CFGHJMPQRVWX]*)$/);
  if (!m || m[1].length + m[2].length !== 8 || m[1].length % 2 || (m[2] && m[3]) || m[3].length === 1) return null;
  const code = (m[1] + m[3]).slice(0, 15);
  if (DIGITS.indexOf(code[0]) > 8 || DIGITS.indexOf(code[1]) > 17) return null; // past the pole or date line
  let lat = -90, lon = -180, latSize, lonSize;
  for (let i = 0; i < Math.min(10, code.length); i += 2) {
    latSize = lonSize = PAIR_STEPS[i / 2];
    lat += DIGITS.indexOf(code[i]) * latSize;
    lon += DIGITS.indexOf(code[i + 1]) * lonSize;
  }
  for (const c of code.slice(10)) {
    latSize /= 5; lonSize /= 4;
    lat += Math.floor(DIGITS.indexOf(c) / 4) * latSize;
    lon += (DIGITS.indexOf(c) % 4) * lonSize;
  }
  return { lat: lat + latSize / 2, lon: lon + lonSize / 2, length: code.length, latSize, lonSize };
}

/** Short code ("9QCJ+2V") plus a nearby position -> the full code closest to it, or null. */
export function completePlusCode(short, lat, lon) {
  const code = String(short).trim().toUpperCase(), missing = 8 - code.indexOf('+');
  if (!code.includes('+') || missing < 2 || missing > 8 || missing % 2) return null;
  const found = parsePlusCode(plusCode(lat, lon).slice(0, missing) + code);
  if (!found) return null;
  const size = 20 ** (2 - missing / 2); // degrees covered by the missing digits
  if (lat + size / 2 < found.lat && found.lat - size >= -90) found.lat -= size;
  else if (lat - size / 2 > found.lat && found.lat + size <= 90) found.lat += size;
  if (lon + size / 2 < found.lon) found.lon -= size;
  else if (lon - size / 2 > found.lon) found.lon += size;
  return plusCode(found.lat, found.lon, found.length);
}

/** Typed text such as "9C3W9QCJ+2V" or "9QCJ+2V Reading" -> { code, short, place }, or null if it isn't one. */
export function readPlusCode(text) {
  const m = String(text).trim().match(/^((?:[2-9CFGHJMPQRVWX]{4}\s?)?[2-9CFGHJMPQRVWX0]{4}\+[2-9CFGHJMPQRVWX]*)(?:[\s,]+(.*))?$/i);
  if (!m) return null;
  const code = m[1].replace(/\s/g, '').toUpperCase();
  return { code, short: code.indexOf('+') < 8, place: (m[2] || '').trim() };
}
