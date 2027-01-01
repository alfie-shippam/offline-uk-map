// Download the map fonts (glyph PBFs) and icon sprites so the map can render
// labels and icons with no internet connection.
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'https://protomaps.github.io/basemaps-assets';
const FONTS = ['Noto Sans Regular', 'Noto Sans Medium', 'Noto Sans Italic'];
const FLAVORS = ['light', 'dark', 'grayscale', 'white', 'black'];

async function get(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      if (attempt >= 5) throw new Error(`${url}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

export async function fetchAssets({ dir, log = console.log }) {
  const jobs = [];
  for (const font of FONTS) {
    for (let start = 0; start < 65536; start += 256) {
      const file = `${start}-${start + 255}.pbf`;
      jobs.push({ url: `${BASE}/fonts/${encodeURIComponent(font)}/${file}`, dest: path.join(dir, 'fonts', font, file) });
    }
  }
  for (const flavor of FLAVORS) {
    for (const suffix of ['.json', '.png', '@2x.json', '@2x.png']) {
      jobs.push({ url: `${BASE}/sprites/v4/${flavor}${suffix}`, dest: path.join(dir, 'sprites', `${flavor}${suffix}`) });
    }
  }
  const todo = jobs.filter((j) => !fs.existsSync(j.dest));
  log(`Fonts & icons: ${todo.length} of ${jobs.length} files to download…`);
  let i = 0, missing = 0;
  const worker = async () => {
    while (i < todo.length) {
      const job = todo[i++];
      const buf = await get(job.url);
      fs.mkdirSync(path.dirname(job.dest), { recursive: true });
      if (buf) fs.writeFileSync(job.dest, buf);
      else missing++;
    }
  };
  await Promise.all(Array.from({ length: 16 }, worker));
  log(`  done${missing ? ` (${missing} glyph ranges not published upstream — skipped)` : ''}`);
}
