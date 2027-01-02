// WGS84 lat/lon <-> Ordnance Survey National Grid (OSGB36) conversion.
// Helmert datum shift + Transverse Mercator, per OS "A guide to coordinate
// systems in Great Britain". Accurate to a few metres — fine for a map.
// Shared by the browser app and the Node server (plain ES module, no deps).

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

const WGS84 = { a: 6378137, b: 6356752.314245 };
const AIRY = { a: 6377563.396, b: 6356256.909 };
const TO_OSGB = { tx: -446.448, ty: 125.157, tz: -542.06, s: 20.4894, rx: -0.1502, ry: -0.247, rz: -0.8421 };
const F0 = 0.9996012717, LAT0 = rad(49), LON0 = rad(-2), N0 = -100000, E0 = 400000;

function toCartesian(lat, lon, { a, b }) {
  const e2 = 1 - (b * b) / (a * a);
  const sinφ = Math.sin(lat), cosφ = Math.cos(lat);
  const ν = a / Math.sqrt(1 - e2 * sinφ * sinφ);
  return [ν * cosφ * Math.cos(lon), ν * cosφ * Math.sin(lon), (1 - e2) * ν * sinφ];
}

function fromCartesian([x, y, z], { a, b }) {
  const e2 = 1 - (b * b) / (a * a);
  const p = Math.hypot(x, y);
  let φ = Math.atan2(z, p * (1 - e2)), prev;
  do {
    prev = φ;
    const ν = a / Math.sqrt(1 - e2 * Math.sin(φ) ** 2);
    φ = Math.atan2(z + e2 * ν * Math.sin(φ), p);
  } while (Math.abs(φ - prev) > 1e-12);
  return [φ, Math.atan2(y, x)];
}

function helmert([x, y, z], t, sign = 1) {
  const tx = sign * t.tx, ty = sign * t.ty, tz = sign * t.tz;
  const s1 = 1 + (sign * t.s) / 1e6;
  const rx = rad((sign * t.rx) / 3600), ry = rad((sign * t.ry) / 3600), rz = rad((sign * t.rz) / 3600);
  return [tx + x * s1 - y * rz + z * ry, ty + x * rz + y * s1 - z * rx, tz - x * ry + y * rx + z * s1];
}

function meridional(φ, { a, b }) {
  const n = (a - b) / (a + b), n2 = n * n, n3 = n2 * n;
  const d = φ - LAT0, s = φ + LAT0;
  return b * F0 * (
    (1 + n + 1.25 * n2 + 1.25 * n3) * d
    - (3 * n + 3 * n2 + (21 / 8) * n3) * Math.sin(d) * Math.cos(s)
    + ((15 / 8) * n2 + (15 / 8) * n3) * Math.sin(2 * d) * Math.cos(2 * s)
    - (35 / 24) * n3 * Math.sin(3 * d) * Math.cos(3 * s)
  );
}

/** WGS84 degrees -> { easting, northing } in metres (OSGB36 National Grid). */
export function toOSGB(latDeg, lonDeg) {
  const [φ, λ] = fromCartesian(helmert(toCartesian(rad(latDeg), rad(lonDeg), WGS84), TO_OSGB), AIRY);
  const { a, b } = AIRY;
  const e2 = 1 - (b * b) / (a * a);
  const sinφ = Math.sin(φ), cosφ = Math.cos(φ), tanφ = Math.tan(φ);
  const ν = (a * F0) / Math.sqrt(1 - e2 * sinφ * sinφ);
  const ρ = (a * F0 * (1 - e2)) / Math.pow(1 - e2 * sinφ * sinφ, 1.5);
  const η2 = ν / ρ - 1;
  const M = meridional(φ, AIRY);
  const t2 = tanφ * tanφ, t4 = t2 * t2;
  const I = M + N0;
  const II = (ν / 2) * sinφ * cosφ;
  const III = (ν / 24) * sinφ * cosφ ** 3 * (5 - t2 + 9 * η2);
  const IIIA = (ν / 720) * sinφ * cosφ ** 5 * (61 - 58 * t2 + t4);
  const IV = ν * cosφ;
  const V = (ν / 6) * cosφ ** 3 * (ν / ρ - t2);
  const VI = (ν / 120) * cosφ ** 5 * (5 - 18 * t2 + t4 + 14 * η2 - 58 * t2 * η2);
  const dλ = λ - LON0;
  return {
    northing: I + II * dλ ** 2 + III * dλ ** 4 + IIIA * dλ ** 6,
    easting: E0 + IV * dλ + V * dλ ** 3 + VI * dλ ** 5,
  };
}

/** OSGB36 easting/northing (metres) -> WGS84 [lat, lon] degrees. */
export function fromOSGB(easting, northing) {
  const { a, b } = AIRY;
  const e2 = 1 - (b * b) / (a * a);
  let φ = LAT0, M = 0;
  do {
    φ = (northing - N0 - M) / (a * F0) + φ;
    M = meridional(φ, AIRY);
  } while (Math.abs(northing - N0 - M) >= 0.00001);
  const sinφ = Math.sin(φ), cosφ = Math.cos(φ), tanφ = Math.tan(φ), secφ = 1 / cosφ;
  const ν = (a * F0) / Math.sqrt(1 - e2 * sinφ * sinφ);
  const ρ = (a * F0 * (1 - e2)) / Math.pow(1 - e2 * sinφ * sinφ, 1.5);
  const η2 = ν / ρ - 1;
  const t2 = tanφ * tanφ, t4 = t2 * t2, t6 = t4 * t2;
  const VII = tanφ / (2 * ρ * ν);
  const VIII = (tanφ / (24 * ρ * ν ** 3)) * (5 + 3 * t2 + η2 - 9 * t2 * η2);
  const IX = (tanφ / (720 * ρ * ν ** 5)) * (61 + 90 * t2 + 45 * t4);
  const X = secφ / ν;
  const XI = (secφ / (6 * ν ** 3)) * (ν / ρ + 2 * t2);
  const XII = (secφ / (120 * ν ** 5)) * (5 + 28 * t2 + 24 * t4);
  const XIIA = (secφ / (5040 * ν ** 7)) * (61 + 662 * t2 + 1320 * t4 + 720 * t6);
  const dE = easting - E0;
  const lat = φ - VII * dE ** 2 + VIII * dE ** 4 - IX * dE ** 6;
  const lon = LON0 + X * dE - XI * dE ** 3 + XII * dE ** 5 - XIIA * dE ** 7;
  const [φw, λw] = fromCartesian(helmert(toCartesian(lat, lon, AIRY), TO_OSGB, -1), WGS84);
  return [deg(φw), deg(λw)];
}

/** Two-letter name of the 100 km square containing an easting/northing, e.g. "TQ". Null if off-grid. */
export function squareLetters(E, N) {
  const e100k = Math.floor(E / 100000), n100k = Math.floor(N / 100000);
  if (e100k < 0 || e100k > 6 || n100k < 0 || n100k > 12) return null;
  let l1 = (19 - n100k) - ((19 - n100k) % 5) + Math.floor((e100k + 10) / 5);
  let l2 = (((19 - n100k) * 5) % 25) + (e100k % 5);
  if (l1 > 7) l1++;
  if (l2 > 7) l2++;
  return String.fromCharCode(65 + l1, 65 + l2);
}

/** WGS84 -> grid reference string like "TQ 30046 80998" (digits: 6, 8 or 10). Null if off-grid. */
export function gridRef(lat, lon, digits = 10) {
  const { easting: E, northing: N } = toOSGB(lat, lon);
  const letters = squareLetters(E, N);
  if (!letters) return null;
  const half = digits / 2;
  const fmt = (v) => String(Math.floor((v % 100000) / 10 ** (5 - half))).padStart(half, '0');
  return `${letters} ${fmt(E)} ${fmt(N)}`;
}

/** Parse "SU 37 15", "NN166712", "TQ3004680998" -> WGS84 [lat, lon] (centre of the square), or null. */
export function parseGridRef(text) {
  const m = String(text).toUpperCase().replace(/\s+/g, '').match(/^([A-HJ-Z])([A-HJ-Z])(\d*)$/);
  if (!m || m[3].length % 2 || m[3].length > 10) return null;
  let l1 = m[1].charCodeAt(0) - 65, l2 = m[2].charCodeAt(0) - 65;
  if (l1 > 7) l1--;
  if (l2 > 7) l2--;
  const e100k = ((l1 - 2) % 5) * 5 + (l2 % 5);
  const n100k = 19 - Math.floor(l1 / 5) * 5 - Math.floor(l2 / 5);
  if (e100k < 0 || e100k > 6 || n100k < 0 || n100k > 12) return null;
  const half = m[3].length / 2;
  const unit = 10 ** (5 - half);
  const e = half ? Number(m[3].slice(0, half)) * unit : 0;
  const n = half ? Number(m[3].slice(half)) * unit : 0;
  return fromOSGB(e100k * 100000 + e + unit / 2, n100k * 100000 + n + unit / 2);
}

// OS National Grid covers Great Britain + Isle of Man; Northern Ireland uses the Irish Grid.
export function inGB(lat, lon) {
  if (lat < 49.8 || lat > 61.1 || lon < -8.7 || lon > 2) return false;
  if (lat > 53.9 && lat < 55.45 && lon < -5.35) return false; // Northern Ireland
  return true;
}
