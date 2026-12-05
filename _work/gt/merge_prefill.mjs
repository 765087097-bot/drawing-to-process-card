// 把预填文件合并进 GT 主模板（仅用于 AI 辅助预检流程，合并后仍需人工逐行确认）。
// 用法：node _work/gt/merge_prefill.mjs RJ-M36-Insert RJ-M36-Insert-2
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const gtDir = path.join(root, '_work', 'gt');
const preDir = path.join(gtDir, 'prefill');

function readCsv(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (c !== '\r') field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  const header = rows[0].map((h) => h.trim());
  return {
    header,
    rows: rows
      .slice(1)
      .filter((r) => r.some((v) => v.trim() !== ''))
      .map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()]))),
  };
}

const esc = (v) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const names = process.argv.slice(2);
if (names.length === 0) {
  console.error('用法：node _work/gt/merge_prefill.mjs <图号> [图号...]');
  process.exit(1);
}

for (const name of names) {
  const gtFile = path.join(gtDir, `${name}.csv`);
  const preFile = path.join(preDir, `${name}.csv`);
  if (!fs.existsSync(preFile)) {
    console.log(`跳过 ${name}：没有预填文件`);
    continue;
  }
  const gt = readCsv(gtFile);
  const pre = readCsv(preFile);

  const fixed = new Map();
  const dims = [];
  for (const r of pre.rows) {
    if (r.field_key === 'dimension') dims.push(r);
    else if (!fixed.has(r.field_key)) fixed.set(r.field_key, r);
  }

  let dimIdx = 0;
  let filled = 0;
  const out = gt.rows.map((g) => {
    const src = g.field_key === 'dimension' ? dims[dimIdx++] : fixed.get(g.field_key);
    if (!src) {
      console.log(`  ! ${name} 第 ${g.seq} 行 ${g.field_key} 预填无对应值，保留空`);
      return g;
    }
    const merged = {
      ...g,
      presence: src.presence,
      truth_value: src.truth_value,
      truth_num: src.truth_num,
      tol_upper: src.tol_upper,
      tol_lower: src.tol_lower,
      unit: src.unit || g.unit,
      note: src.note,
      annotator: 'gt-prefill',
    };
    if (src.presence && src.presence !== '') filled++;
    return merged;
  });

  const lines = [gt.header.join(',')];
  for (const r of out) lines.push(gt.header.map((h) => esc(r[h])).join(','));
  fs.writeFileSync(gtFile, lines.join('\n') + '\n', 'utf8');
  console.log(`${name}: 合并 ${filled} 行（模板 ${gt.rows.length} 行，预填尺寸 ${dims.length} 行）`);
}
