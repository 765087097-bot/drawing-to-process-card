// 尺寸召回诊断（只读）：对比 GT 的尺寸行与数据库里 AI 抽取的尺寸行。
// 用法：node _work/gt/dim_recall.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = process.cwd();
const webDir = path.join(root, 'web');
const require = createRequire(path.join(webDir, 'package.json'));
const { createClient } = require('@supabase/supabase-js');

function loadEnv(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}
const env = loadEnv(path.join(webDir, '.env.local'));
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

function parseCsv(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let f = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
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

const num = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};

const files = fs.readdirSync(path.join(root, '_work', 'gt')).filter((f) => f.endsWith('.csv'));
let gtTotal = 0;
let matched = 0;
const missedRows = [];
const extraRows = [];

for (const file of files) {
  const gt = parseCsv(path.join(root, '_work', 'gt', file));
  const drawingId = gt[0]?.drawing_id;
  const name = gt[0]?.drawing_no ?? file;
  if (!drawingId) continue;

  const { data, error } = await db
    .from('drawing_fields')
    .select('field_key, field_value, value_num, tol_upper, tol_lower, unit')
    .eq('drawing_id', drawingId)
    .eq('field_key', 'dimension');
  if (error) {
    console.log(`${name}: 查询失败 ${error.message}`);
    continue;
  }

  const gtDims = gt.filter((r) => r.field_key === 'dimension' && r.presence === 'present' && num(r.truth_num) !== null);
  const aiDims = (data ?? []).map((d) => ({ ...d, n: Number(d.value_num) })).filter((d) => Number.isFinite(d.n));
  const used = new Set();

  let hit = 0;
  for (const g of gtDims) {
    const gn = num(g.truth_num);
    const idx = aiDims.findIndex((a, i) => !used.has(i) && Math.abs(a.n - gn) < 0.011);
    if (idx >= 0) {
      used.add(idx);
      hit++;
    } else {
      missedRows.push({
        drawing: name,
        value: g.truth_value,
        nominal: gn,
        tol: g.tol_upper || g.tol_lower ? `${g.tol_upper}/${g.tol_lower}` : '',
      });
    }
  }
  for (let i = 0; i < aiDims.length; i++) {
    if (!used.has(i)) extraRows.push({ drawing: name, value: aiDims[i].field_value, nominal: aiDims[i].n });
  }

  gtTotal += gtDims.length;
  matched += hit;
  console.log(`${name}: GT 尺寸 ${gtDims.length}，AI 抽到 ${aiDims.length}，命中 ${hit}，召回 ${(hit / Math.max(1, gtDims.length) * 100).toFixed(1)}%`);
}

console.log(`\n合计：GT ${gtTotal}，命中 ${matched}，召回 ${(matched / Math.max(1, gtTotal) * 100).toFixed(1)}%`);
const withTol = missedRows.filter((m) => m.tol).length;
console.log(`漏检 ${missedRows.length} 条：其中有公差 ${withTol} 条、无公差 ${missedRows.length - withTol} 条`);
console.log('\n漏检明细（最多 40 条）：');
for (const m of missedRows.slice(0, 40)) console.log(`  ${m.drawing}  ${m.value}  公差=${m.tol || '无'}`);
console.log(`\nAI 多抽 ${extraRows.length} 条（最多 15 条）：`);
for (const e of extraRows.slice(0, 15)) console.log(`  ${e.drawing}  ${e.value}`);

fs.writeFileSync(
  path.join(root, '_work', 'gt', 'dim_recall.json'),
  JSON.stringify({ gtTotal, matched, missedRows, extraRows }, null, 2),
  'utf8'
);
