// Resumable file download with progress (pure Node).
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const fmt = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(0)} MB`);

export async function downloadFile(url, dest, { log = console.log, label = url } = {}) {
  const head = await fetch(url, { method: 'HEAD' });
  if (!head.ok) throw new Error(`HTTP ${head.status} for ${url}`);
  const total = Number(head.headers.get('content-length')) || 0;
  if (fs.existsSync(dest) && total && fs.statSync(dest).size === total) {
    log(`  ${label}: already downloaded`);
    return;
  }
  const part = `${dest}.part`;
  for (let attempt = 1; ; attempt++) {
    let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    try {
      // If-Range: if the file changed upstream since the partial download, the server sends it whole again.
      const validator = head.headers.get('etag') || head.headers.get('last-modified');
      const res = await fetch(url, { headers: have ? { Range: `bytes=${have}-`, ...(validator ? { 'If-Range': validator } : {}) } : {} });
      if (have && res.status !== 206) have = 0;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      let got = have, lastLog = 0;
      const t0 = Date.now();
      const body = Readable.fromWeb(res.body);
      body.on('data', (chunk) => {
        got += chunk.length;
        if (Date.now() - lastLog > 3000) {
          lastLog = Date.now();
          const rate = (got - have) / ((Date.now() - t0) / 1000 || 1);
          const eta = total && rate ? Math.ceil((total - got) / rate / 60) : '?';
          log(`  ${label}: ${total ? ((got / total) * 100).toFixed(1) : '?'}%  ${fmt(got)}${total ? ` / ${fmt(total)}` : ''}  ETA ${eta} min`);
        }
      });
      await pipeline(body, fs.createWriteStream(part, { flags: have ? 'a' : 'w' }));
      if (total && fs.statSync(part).size !== total) throw new Error('incomplete download');
      fs.renameSync(part, dest);
      log(`  ${label}: done (${fmt(fs.statSync(dest).size)})`);
      return;
    } catch (err) {
      if (attempt >= 8) throw err;
      log(`  ${label}: ${err.message} — retrying…`);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}
