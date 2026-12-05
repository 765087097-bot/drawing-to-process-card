// 临时诊断：打印指定图纸 OCR 文本块中含数字的行，检查漏检尺寸是否真的在文本里。
// 用法：node _work/gt/_diag_ocr_all.mjs DWG-0002_p1.png
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const webDir = path.join(root, 'web');
const env = {};
for (const line of fs.readFileSync(path.join(webDir, '.env.local'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const imgName = process.argv[2] ?? 'DWG-0002_p1.png';
const file = path.join(
  root,
  'AI原生人才计划',
  '飞沃-客户图纸图像数据集-脱敏版-v0.1',
  '飞沃-客户图纸图像数据集-脱敏版-v0.1',
  '图纸图像',
  imgName
);
const buf = fs.readFileSync(file);
const fd = new FormData();
fd.append('file', new Blob([new Uint8Array(buf)], { type: 'image/png' }), imgName);
fd.append('max_pages', '5');
const res = await fetch('http://127.0.0.1:8001/ocr', {
  method: 'POST',
  headers: { 'X-OCR-Token': env.OCR_SERVICE_TOKEN },
  body: fd,
});
const j = await res.json();
const blocks = j.pages.flatMap((p) => p.blocks);
console.log(`blocks=${blocks.length} size=${j.pages[0]?.width}x${j.pages[0]?.height}`);
for (const b of blocks) {
  if (/\d/.test(b.text)) console.log(`  [${b.conf}] ${b.text}`);
}
