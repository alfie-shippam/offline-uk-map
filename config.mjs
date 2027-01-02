import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.dirname(fileURLToPath(import.meta.url));

// Where the downloaded map data lives (≈4 GB). Default: ./data
// To keep it somewhere else (e.g. out of a OneDrive-synced folder), either put
// the folder path on the first line of data-dir.txt next to this file, or set
// the OFFLINE_MAP_DATA environment variable.
function dataDir() {
  if (process.env.OFFLINE_MAP_DATA) return process.env.OFFLINE_MAP_DATA;
  const pointer = path.join(ROOT, 'data-dir.txt');
  if (fs.existsSync(pointer)) {
    const line = fs.readFileSync(pointer, 'utf8').split(/\r?\n/)[0].trim();
    if (line) return path.resolve(ROOT, line);
  }
  return path.join(ROOT, 'data');
}
export const DATA_DIR = path.resolve(dataDir());

export const MAP_FILE = path.join(DATA_DIR, 'uk.pmtiles');
export const SEARCH_DB = path.join(DATA_DIR, 'search.db');
export const RESOURCES_DB = path.join(DATA_DIR, 'resources.db');
export const ASSETS_DIR = path.join(DATA_DIR, 'assets');
export const ROUTING_DIR = path.join(DATA_DIR, 'routing');
export const OSM_DIR = path.join(DATA_DIR, 'osm');

// United Kingdom (plus Isle of Man and the Channel Islands), west,south,east,north.
// Shetland reaches 60.86N, the Isles of Scilly 6.45W, Fermanagh 8.18W.
export const UK_BBOX = [-8.75, 49.1, 1.85, 60.95];

export const PORT = Number(process.env.PORT || 8765);
