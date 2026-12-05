// 临时诊断：看 OCR 文本里与漏检尺寸相关的文本块长什么样。
// 用法：node _work/gt/_diag_ocr_text.mjs
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const webDir = path.join(root, 'web');
const env = {};
for (const line of fs.readFileSync(path.join(webDir, '.env.local'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const token = env.OCR_SERVICE_TOKEN ?? '';
const file = path.join(
  root,
  'AI原生人才计划',
  '飞沃-客户图纸图像数据集-脱敏版-v0.1',
  '飞沃-客户图纸图像数据集-脱敏版-v0.1',
  '图纸图像',
  'DWG-0001_p1.png'
);
const buf = fs.readFileSync(file);
const fd = new FormData();
fd.append('file', new Blob([buf], { type: 'image/png' }), 'DWG-0001_p1.png');
fd.append('max_pages', '5');
const res = await fetch('http://127.0.0.1:8001/ocr', {
  method: 'POST',
  headers: token ? { 'X-OCR-Token': token } : {},
  body: fd,
});
const j = await res.json();
const blocks = j.pages.flatMap((p) => p.blocks);
const keys = ['58', '32', '2.0', '2,0', 'R7', 'R 7', '5', 'DETAIL'];
for (const k of keys) {
  console.log(`\n--- 含「${k}」的块`);
  for (const b of blocks) if (b.text.includes(k)) console.log(`  [${b.conf}] ${b.text}  bbox=${b.bbox.join(',')}`);
}
