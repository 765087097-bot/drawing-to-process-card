// 临时诊断：调 OCR 服务，按 GT 尺寸逐条检查 OCR 文本是否覆盖（逗号小数归一后比对）。
// 用法：node _work/gt/_diag_ocr.mjs DWG-0001_p1.png BD-001558-B2.csv
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const env = {};
for (const line of fs.readFileSync(path.join(root, 'web', '.env.local'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const base = (env.OCR_SERVICE_URL ?? 'http://127.0.0.1:8001').replace(/\/+$/, '');
const imgName = process.argv[2] ?? 'DWG-0001_p1.png';
const gtName = process.argv[3] ?? 'BD-001558-B2.csv';

const imgPath = path.join(
  root,
  'AI原生人才计划',
  '飞沃-客户图纸图像数据集-脱敏版-v0.1',
  '飞沃-客户图纸图像数据集-脱敏版-v0.1',
  '图纸图像',
  imgName
);
const buf = fs.readFileSync(imgPath);
const form = new FormData();
form.append('file', new Blob([new Uint8Array(buf)], { type: 'image/png' }), imgName);
form.append('max_pages', '5');

const t0 = Date.now();
const res = await fetch(`${base}/ocr`, {
  method: 'POST',
  headers: { 'X-OCR-Token': env.OCR_SERVICE_TOKEN },
  body: form,
});
const json = await res.json();
if (!res.ok) {
  console.log('OCR 失败', res.status, JSON.stringify(json).slice(0, 300));
  process.exit(1);
}
const blocks = json.pages.flatMap((p) => p.blocks);
const text = blocks.map((b) => b.text).join('\n').replace(/(\d),(\d)/g, '$1.$2');
console.log(`engine=${json.engine} blocks=${blocks.length} chars=${text.length} 耗时=${((Date.now() - t0) / 1000).toFixed(1)}s`);

function parseCsv(file) {
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let f = '';
  let q = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (q) {
      if (c === '"') {
        if (raw[i + 1] === '"') {
          f += '"';
          i++;
        } else q = false;
      } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(f);
      f = '';
    } else if (c === '\n') {
      row.push(f);
      rows.push(row);
      row = [];
      f = '';
    } else if (c !== '\r') f += c;
  }
  if (f !== '' || row.length) {
    row.push(f);
    rows.push(row);
  }
  const header = rows[0].map((h) => h.trim());
  return rows
    .slice(1)
    .filter((r) => r.some((v) => v.trim() !== ''))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()])));
}

const gt = parseCsv(path.join(root, '_work', 'gt', gtName)).filter(
  (r) => r.field_key === 'dimension' && r.presence === 'present' && r.truth_num
);
let hit = 0;
const miss = [];
for (const g of gt) {
  const n = String(Number(g.truth_num));
  if (text.includes(n)) hit++;
  else miss.push(`${g.truth_value} (${g.truth_num})`);
}
console.log(`GT 尺寸 ${gt.length}，OCR 文本覆盖 ${hit}（${((hit / gt.length) * 100).toFixed(1)}%）`);
if (miss.length) console.log('OCR 未覆盖：\n  ' + miss.join('\n  '));
