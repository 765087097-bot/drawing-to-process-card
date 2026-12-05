/**
 * 生成 3 张样图的“空白盲标模板”（A 口径：真盲标重标）。
 *
 * 红线：只搬结构列（0-6），truth 相关列（7-16）一律写空。
 * 本脚本从不把源文件第 7-16 列写入输出，也不读取 k1/ 、prefill/ 目录。
 *
 * 用法：
 *   node _work/gt/blind/make_blind_templates.mjs            # 已存在则跳过，保护已填标注
 *   node _work/gt/blind/make_blind_templates.mjs --force    # 覆盖（仅当目标文件 truth 列全空时允许）
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../..'); // blind -> gt -> _work -> 项目根
const gtDir = path.join(root, '_work/gt');
const outDir = path.join(gtDir, 'blind');
const force = process.argv.includes('--force');

// 与 score_accuracy.mjs / web/lib/ai/fields.ts 对齐的 17 列
const HEADER = [
  'drawing_id', 'drawing_no', 'file_name', 'field_key', 'seq', 'field_label', 'is_key',
  'presence', 'truth_value', 'truth_num', 'tol_upper', 'tol_lower', 'unit', 'note',
  'annotator', 'reviewer', 'reviewed_at',
];
const STRUCT_COLS = 7; // 0..6 可搬；7..16 必须留空

const FILES = ['BD-001558-B2.csv', 'RJ-M36-Insert.csv', 'RJ-M36-Insert-2.csv'];

/** 最小 CSV 解析（支持引号、转义双引号、BOM、CRLF） */
function parseCsv(text) {
  const t = text.replace(/^\uFEFF/, '');
  const rows = [];
  let cur = '', row = [], q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"') {
        if (t[i + 1] === '"') { cur += '"'; i++; } else { q = false; }
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c === '\r') { /* skip */ }
    else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
const line = (cells) => cells.map(q).join(',');

/** 目标已有文件里是否已有人填过内容（truth 7-16 任一非空） */
function hasAnnotatedValues(file) {
  if (!fs.existsSync(file)) return false;
  const rows = parseCsv(fs.readFileSync(file, 'utf8')).slice(1);
  return rows.some((r) => r.slice(STRUCT_COLS, 17).some((v) => String(v ?? '').trim() !== ''));
}

fs.mkdirSync(outDir, { recursive: true });

const summary = [];
for (const name of FILES) {
  const src = path.join(gtDir, name);
  if (!fs.existsSync(src)) throw new Error(`结构源缺失：${src}`);
  const rows = parseCsv(fs.readFileSync(src, 'utf8'));
  const header = rows[0].map((s) => s.trim());
  if (header.length !== HEADER.length || HEADER.some((h, i) => header[i] !== h)) {
    throw new Error(`${name} 表头与 17 列口径不一致：${header.join(',')}`);
  }

  const body = rows.slice(1).filter((r) => r.length > 3 && String(r[3] ?? '').trim() !== '');
  const outName = name.replace(/\.csv$/, '_blind.csv');
  const outFile = path.join(outDir, outName);

  if (fs.existsSync(outFile) && !force) {
    console.log(`跳过（已存在，保护已填标注）：${outName}`);
    continue;
  }
  if (force && hasAnnotatedValues(outFile)) {
    throw new Error(`拒绝覆盖：${outName} 已有人工填写内容，请先备份或改名`);
  }

  const out = [line(HEADER)];
  for (const r of body) {
    // 只搬 0-6；7-16 强制为空，不读取源值
    const struct = [];
    for (let i = 0; i < STRUCT_COLS; i++) struct.push(String(r[i] ?? ''));
    const blank = new Array(17 - STRUCT_COLS).fill('');
    out.push(line([...struct, ...blank]));
  }
  fs.writeFileSync(outFile, '\uFEFF' + out.join('\r\n') + '\r\n', 'utf8');

  const k1 = body.filter((r) => String(r[6]).trim().toUpperCase() === 'Y').length;
  const dims = body.filter((r) => String(r[3]).trim() === 'dimension').length;
  summary.push({ file: outName, rows: body.length, k1, nonK1: body.length - k1, dims });
  console.log(`已生成：${outName}（${body.length} 行 / K1 ${k1} / 非K1 ${body.length - k1} / 尺寸 ${dims}）`);
}

console.log('\n汇总（结构口径，供抽检与校验使用）：');
for (const s of summary) {
  console.log(`  ${s.file}: rows=${s.rows} k1=${s.k1} nonK1=${s.nonK1} dims=${s.dims}`);
}
console.log('\n提醒：truth 相关列全部留空，presence 只允许 present / absent / illegible。');
