// Read-only access to the resource index built by scripts/lib/build-resources.mjs.
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { CATEGORIES } from './public/resources.js';

const LABEL = new Map(CATEGORIES.flatMap((c) => Object.entries(c.kinds)));

export class ResourceIndex {
  /** Returns null if the index has not been built yet. */
  static open(file) { return fs.existsSync(file) ? new ResourceIndex(file) : null; }

  constructor(file) {
    const db = new DatabaseSync(file, { readOnly: true });
    this.rows = db.prepare('SELECT id, cat, kind, name, lat, lon FROM resources WHERE cat = ? AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? LIMIT ?');
  }

  /** Places of one category inside [west, south, east, north]. */
  inBox(cat, [w, s, e, n], limit = -1) {
    return this.rows.all(cat, s, n, w, e, limit).map((r) => ({
      id: r.id, cat: r.cat, name: r.name || LABEL.get(r.kind), kind: LABEL.get(r.kind), type: r.kind, lat: r.lat, lon: r.lon,
    }));
  }
}
