import fs from 'node:fs';
import path from 'node:path';

const env = {};
for (const line of fs.readFileSync('web/.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}

const file = process.argv[2];
const base = (env.OCR_SERVICE_URL || 'http://127.0.0.1:8001').replace(/\/+$/, '');

const health = await fetch(`${base}/health`).then((r) => r.json());
console.log('health:', JSON.stringify(health));

const buf = fs.readFileSync(file);
const isPdf = file.toLowerCase().endsWith('.pdf');
const form = new FormData();
form.append(
  'file',
  new Blob([new Uint8Array(buf)], { type: isPdf ? 'application/pdf' : 'image/png' }),
  path.basename(file)
);
form.append('max_pages', '1');

const t0 = Date.now();
const res = await fetch(`${base}/ocr`, {
  method: 'POST',
  headers: { 'X-OCR-Token': env.OCR_SERVICE_TOKEN || '' },
  body: form,
});
const text = await res.text();
console.log(`status ${res.status}, ${Date.now() - t0} ms`);
if (!res.ok) {
  console.log(text.slice(0, 500));
  process.exit(1);
}
const j = JSON.parse(text);
console.log(`engine=${j.engine} pages=${j.pages.length} blocks=${j.pages[0].blocks.length} size=${j.pages[0].width}x${j.pages[0].height}`);
const confs = j.pages[0].blocks.map((b) => b.conf).filter((c) => c !== null);
console.log(`conf min=${Math.min(...confs).toFixed(3)} avg=${(confs.reduce((a, b) => a + b, 0) / confs.length).toFixed(3)} max=${Math.max(...confs).toFixed(3)}`);
console.log('--- 全部文本块 ---');
for (const b of j.pages[0].blocks) console.log(`${(b.conf ?? 1).toFixed(2)}  ${b.text}`);
