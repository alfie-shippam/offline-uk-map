// One-off download of everything the app needs to work offline.
//
//   node scripts/setup-data.mjs                 # everything, full detail
//   node scripts/setup-data.mjs --maxzoom=14    # smaller map (less street detail)
//   node scripts/setup-data.mjs --only=routing  # just some parts: assets,search,map,resources,routing
//   node scripts/setup-data.mjs --dry-run       # show the map download size only
//   node scripts/setup-data.mjs --keep-osm      # keep the raw OpenStreetMap files after building routing
//
// Interrupted downloads resume where they left off when run again.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, MAP_FILE, SEARCH_DB, RESOURCES_DB, ASSETS_DIR, ROUTING_DIR, OSM_DIR, UK_BBOX } from '../config.mjs';
import { extract } from './lib/pmtiles-extract.mjs';
import { buildResources } from './lib/build-resources.mjs';
import { buildSearch } from './lib/build-search.mjs';
import { fetchAssets } from './lib/fetch-assets.mjs';
import { downloadFile } from './lib/download.mjs';
import { buildRouting } from './lib/build-routing.mjs';

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? true];
}));
const parts = args.only ? String(args.only).split(',') : ['assets', 'search', 'map', 'resources', 'routing'];
const maxZoom = Number(args.maxzoom ?? 15);
const force = !!args.force;

async function latestBuild() {
  const res = await fetch('https://build-metadata.protomaps.dev/builds.json');
  if (!res.ok) throw new Error(`Could not list Protomaps builds (HTTP ${res.status})`);
  const builds = await res.json();
  const last = builds.filter((b) => /^\d{8}\.pmtiles$/.test(b.key)).sort((a, b) => a.key.localeCompare(b.key)).pop();
  return `https://build.protomaps.com/${last.key}`;
}

fs.mkdirSync(DATA_DIR, { recursive: true });
console.log(`Data folder: ${DATA_DIR}\n`);

if (parts.includes('assets') && !args['dry-run']) {
  await fetchAssets({ dir: ASSETS_DIR });
  console.log();
}

if (parts.includes('search') && !args['dry-run']) {
  if (fs.existsSync(SEARCH_DB) && !force) console.log('Search database already built (use --force to rebuild).\n');
  else { await buildSearch({ out: SEARCH_DB, bbox: UK_BBOX }); console.log(); }
}

if (parts.includes('map')) {
  if (fs.existsSync(MAP_FILE) && !force && !args['dry-run']) {
    console.log('Map already downloaded (use --force to download a fresh copy).');
  } else {
    const url = args.source || await latestBuild();
    console.log(`Map source: ${url} (OpenStreetMap data via Protomaps)`);
    if (fs.existsSync(MAP_FILE) && force) fs.rmSync(MAP_FILE);
    await extract({ url, out: MAP_FILE, bbox: UK_BBOX, maxZoom, dryRun: !!args['dry-run'] });
  }
}

// Built from the map file, so it needs no download. A new map always gets a new index.
if ((parts.includes('resources') || parts.includes('map')) && !args['dry-run']) {
  console.log();
  const upToDate = fs.existsSync(RESOURCES_DB) && fs.existsSync(MAP_FILE) && fs.statSync(RESOURCES_DB).mtimeMs > fs.statSync(MAP_FILE).mtimeMs;
  if (!fs.existsSync(MAP_FILE)) console.log('Resource index skipped: it is built from the map, which is not downloaded yet.');
  else if (upToDate && !(force && parts.includes('resources'))) console.log('Resource index already built (use --force to rebuild).');
  else {
    console.log('Indexing water, medical, food, fuel, shelter and tools from the map (no internet needed)…');
    await buildResources({ mapFile: MAP_FILE, out: RESOURCES_DB });
  }
}

if (parts.includes('routing') && !args['dry-run']) {
  console.log();
  if (fs.existsSync(path.join(ROUTING_DIR, 'graph.bin')) && !force) {
    console.log('Routing already built (use --force to rebuild).');
  } else {
    // OpenStreetMap extracts from Geofabrik (ODbL). The UK file excludes the Crown Dependencies.
    const extracts = ['united-kingdom', 'isle-of-man', 'guernsey-jersey'];
    console.log('Downloading OpenStreetMap road data for routing (≈2.3 GB, deleted after the build)…');
    fs.mkdirSync(OSM_DIR, { recursive: true });
    const files = [];
    for (const name of extracts) {
      const file = path.join(OSM_DIR, `${name}-latest.osm.pbf`);
      await downloadFile(`https://download.geofabrik.de/europe/${name}-latest.osm.pbf`, file, { label: name });
      files.push(file);
    }
    console.log('Building the routing network (takes a few minutes)…');
    buildRouting({ pbfs: files, outDir: ROUTING_DIR, bbox: UK_BBOX });
    if (!args['keep-osm']) fs.rmSync(OSM_DIR, { recursive: true, force: true });
  }
}

console.log('\nAll done. Start the map with:  npm start   (or double-click start.bat)');
