// Build the offline search database (places + postcodes) from GeoNames.
// Data: GeoNames (CC BY 4.0) https://www.geonames.org/ — postcode data
// contains Ordnance Survey / Royal Mail / ONS data (Open Government Licence).
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { unzip } from './unzip.mjs';

const GN = 'https://download.geonames.org/export';

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} downloading ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

const COUNTRY = { ENG: 'England', SCT: 'Scotland', WLS: 'Wales', NIR: 'Northern Ireland', IM: 'Isle of Man', JE: 'Jersey', GG: 'Guernsey' };

const KIND = {
  PPLC: 'Capital city', PPLX: 'Area', PPLL: 'Locality', PPLF: 'Farm', PPLH: 'Historic place', PPLQ: 'Abandoned place',
  ADM1: 'Country', ADM2: 'County / authority', ADM3: 'District', ADMD: 'Admin area',
  HLL: 'Hill', HLLS: 'Hills', MT: 'Mountain', MTS: 'Mountains', PK: 'Peak', PKS: 'Peaks', RDGE: 'Ridge', CLF: 'Cliff',
  VAL: 'Valley', PASS: 'Pass', ISL: 'Island', ISLS: 'Islands', PEN: 'Peninsula', PT: 'Point', CAPE: 'Cape', MOOR: 'Moor',
  BCH: 'Beach', CAVE: 'Cave', GRGE: 'Gorge', CRTR: 'Crater', UPLD: 'Upland',
  LK: 'Lake', LKS: 'Lakes', RSV: 'Reservoir', STM: 'River / stream', BAY: 'Bay', COVE: 'Cove', INLT: 'Inlet',
  ESTY: 'Estuary', SD: 'Sound', CHN: 'Channel', FLLS: 'Waterfall', CNL: 'Canal', HBR: 'Harbour', LGN: 'Lagoon',
  PND: 'Pond', SPNG: 'Spring', MRSH: 'Marsh', LOCH: 'Loch',
  PRK: 'Park', RESN: 'Nature reserve', RESF: 'Forest reserve', AREA: 'Area', LCTY: 'Locality', RGN: 'Region',
  PRT: 'Port', CTRB: 'Business centre',
  FRST: 'Forest', WD: 'Wood',
  AIRP: 'Airport', AIRF: 'Airfield', RSTN: 'Railway station', MTRO: 'Metro station', BUSTN: 'Bus station',
  CSTL: 'Castle', CH: 'Church', CTHDR: 'Cathedral', MSQE: 'Mosque', MNSTY: 'Monastery', RUIN: 'Ruin', ANS: 'Ancient site',
  MUS: 'Museum', HTL: 'Hotel', SCH: 'School', UNIV: 'University', HSP: 'Hospital', STDM: 'Stadium', LTHSE: 'Lighthouse',
  MALL: 'Shopping centre', BDG: 'Bridge', TNL: 'Tunnel', DAM: 'Dam', MN: 'Mine', QRY: 'Quarry', CMP: 'Camp',
  HSTS: 'Historic site', MNMT: 'Monument', PAL: 'Palace', TOWR: 'Tower', GDN: 'Garden', ZOO: 'Zoo', FT: 'Fort',
  HSE: 'House', EST: 'Estate', FRM: 'Farm', PIER: 'Pier', RECG: 'Golf course', RECR: 'Racetrack', THTR: 'Theatre',
};
const CLASS_KIND = { A: 'Area', H: 'Water', L: 'Area', P: 'Place', R: 'Road', S: 'Landmark', T: 'Landform', U: 'Undersea', V: 'Woodland' };
const CLASS_RANK = { P: 50, A: 40, T: 30, H: 25, L: 20, S: 15, V: 10, R: 5, U: 0 };
const LATIN = /^[\p{Script=Latin}\d\s'’.,&()\/-]+$/u;

function kindOf(cls, code, pop) {
  if (cls === 'P' && !KIND[code]) return pop >= 100000 ? 'City' : pop >= 5000 ? 'Town' : 'Village / place';
  return KIND[code] || CLASS_KIND[cls] || 'Place';
}

export async function buildSearch({ out, bbox, log = console.log }) {
  const [w, s, e, n] = bbox;
  log('Downloading GeoNames places (3.7 MB), postcodes (15 MB), admin names (2.4 MB)…');
  // GeoNames lists the Crown Dependencies as their own countries.
  const EXTRA = ['IM', 'JE', 'GG'];
  const [gbZip, pcZip, admin2, ...extra] = await Promise.all([
    download(`${GN}/dump/GB.zip`),
    download(`${GN}/zip/GB_full.csv.zip`),
    download(`${GN}/dump/admin2Codes.txt`),
    ...EXTRA.flatMap((cc) => [download(`${GN}/dump/${cc}.zip`), download(`${GN}/zip/${cc}.zip`)]),
  ]);
  const placeFiles = [['GB', unzip(gbZip)['GB.txt']], ...EXTRA.map((cc, i) => [cc, unzip(extra[i * 2])[`${cc}.txt`]])];
  const postcodeFiles = [unzip(pcZip)['GB_full.txt'], ...EXTRA.map((cc, i) => unzip(extra[i * 2 + 1])[`${cc}.txt`])];

  const counties = new Map();
  for (const line of admin2.toString('utf8').split('\n')) {
    if (!line.startsWith('GB.')) continue;
    const [code, name] = line.split('\t');
    counties.set(code, name);
  }

  const tmp = `${out}.tmp`;
  fs.rmSync(tmp, { force: true });
  const db = new DatabaseSync(tmp);
  db.exec(`
    PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;
    CREATE TABLE places (id INTEGER PRIMARY KEY, name TEXT, kind TEXT, region TEXT, lat REAL, lon REAL, rank REAL);
    CREATE VIRTUAL TABLE places_fts USING fts5(name, alt, content='', tokenize='unicode61 remove_diacritics 2', prefix='2 3');
    CREATE TABLE postcodes (key TEXT PRIMARY KEY, pc TEXT, place TEXT, region TEXT, lat REAL, lon REAL) WITHOUT ROWID;
    CREATE TABLE outcodes (key TEXT PRIMARY KEY, place TEXT, region TEXT, lat REAL, lon REAL) WITHOUT ROWID;
  `);

  // ---- places ----
  const insPlace = db.prepare('INSERT INTO places VALUES (?,?,?,?,?,?,?)');
  const insFts = db.prepare('INSERT INTO places_fts (rowid, name, alt) VALUES (?,?,?)');
  let nPlaces = 0;
  db.exec('BEGIN');
  for (const [cc, buf] of placeFiles) for (const line of buf.toString('utf8').split('\n')) {
    const f = line.split('\t');
    if (f.length < 15) continue;
    const [id, name, ascii, alts, latS, lonS, cls, code, , , a1, a2] = f;
    const lat = +latS, lon = +lonS, pop = +f[14] || 0;
    if (!(lon >= w && lon <= e && lat >= s && lat <= n)) continue; // drops overseas territories
    let rank = (CLASS_RANK[cls] ?? 0) + Math.log10(pop + 1) * 10;
    if (code === 'PPLC') rank += 30;
    else if (code === 'PPLA') rank += 15;
    else if (code === 'PPLA2') rank += 8;
    else if (code === 'ADM1') rank += 20;
    else if (code === 'PPLX' || code === 'PPLL') rank -= 8;
    const county = counties.get(`GB.${a1}.${a2}`);
    const country = cc === 'GB' ? COUNTRY[a1] : COUNTRY[cc];
    const region = [county !== name ? county : null, country].filter(Boolean).join(', ');
    const altSet = new Set([ascii]);
    for (const a of (alts || '').split(',')) if (a && a.length < 60 && LATIN.test(a)) altSet.add(a);
    altSet.delete(name);
    const kind = cc !== 'GB' && code.startsWith('ADM') ? 'Parish' : kindOf(cls, code, pop);
    insPlace.run(+id, name, kind, region, lat, lon, rank);
    insFts.run(+id, name, [...altSet].join(' | '));
    nPlaces++;
  }
  db.exec('COMMIT');
  log(`  ${nPlaces.toLocaleString()} places`);

  // ---- postcodes ----
  const insPc = db.prepare('INSERT OR IGNORE INTO postcodes VALUES (?,?,?,?,?,?)');
  const out_ = new Map();
  let nPc = 0;
  db.exec('BEGIN');
  for (const buf of postcodeFiles) for (const line of buf.toString('utf8').split('\n')) {
    const f = line.split('\t');
    if (f.length < 11) continue;
    const pc = f[1].trim().toUpperCase();
    const lat = +f[9], lon = +f[10];
    if (!pc || !Number.isFinite(lat)) continue;
    const region = [f[7] || f[5], f[3] || COUNTRY[f[0]]].filter(Boolean).join(', ');
    insPc.run(pc.replace(/\s+/g, ' '), pc, f[2], region, lat, lon);
    nPc++;
    const oc = pc.split(' ')[0];
    const o = out_.get(oc) || { lat: 0, lon: 0, n: 0, places: new Map(), regions: new Map() };
    o.lat += lat; o.lon += lon; o.n++;
    o.places.set(f[2], (o.places.get(f[2]) || 0) + 1);
    o.regions.set(region, (o.regions.get(region) || 0) + 1);
    out_.set(oc, o);
  }
  const insOc = db.prepare('INSERT INTO outcodes VALUES (?,?,?,?,?)');
  for (const [oc, o] of out_) {
    const top = (m) => [...m].sort((a, b) => b[1] - a[1])[0][0];
    insOc.run(oc, top(o.places), top(o.regions), o.lat / o.n, o.lon / o.n);
  }
  db.exec('COMMIT');
  log(`  ${nPc.toLocaleString()} postcodes, ${out_.size.toLocaleString()} postcode districts`);

  db.exec("INSERT INTO places_fts(places_fts) VALUES('optimize'); VACUUM;");
  db.close();
  fs.renameSync(tmp, out);
  log(`Wrote ${out} (${(fs.statSync(out).size / 1e6).toFixed(0)} MB)`);
}
