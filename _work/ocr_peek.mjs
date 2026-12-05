import fs from 'node:fs';

const file = process.argv[2];
const pattern = new RegExp(process.argv[3] ?? '.', 'i');
const fd = new FormData();
fd.append('file', new Blob([fs.readFileSync(file)]), 'page.png');
const r = await fetch('http://127.0.0.1:8001/ocr', { method: 'POST', body: fd });
const j = await r.json();
console.log(`HTTP ${r.status}  blocks=${(j.blocks ?? []).length}`);
for (const b of j.blocks ?? []) if (pattern.test(b.text)) console.log(`${(b.conf ?? 0).toFixed(2)}  ${b.text}`);
