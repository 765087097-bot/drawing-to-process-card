import fs from 'node:fs';
import path from 'node:path';

const base = 'http://127.0.0.1:3000';
const file = process.argv[2];

const form = new FormData();
form.append(
  'file',
  new Blob([new Uint8Array(fs.readFileSync(file))], { type: 'image/png' }),
  path.basename(file)
);
const up = await fetch(`${base}/api/upload`, { method: 'POST', body: form });
const upJson = await up.json();
console.log('upload:', up.status, JSON.stringify(upJson));

if (!upJson.ok) process.exit(1);

const t0 = Date.now();
const pr = await fetch(`${base}/api/drawings/${upJson.id}/parse`, { method: 'POST' });
const prText = await pr.text();
console.log(`parse: ${pr.status}, ${Date.now() - t0} ms`);
console.log(prText.slice(0, 2000));
console.log('drawingId=' + upJson.id);
