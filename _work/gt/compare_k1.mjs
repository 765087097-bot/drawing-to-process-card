// K1 双人一致性比对（只读）：先按字段/数值对齐，再比对，避免两侧尺寸顺序不同造成假分歧。
// 用法：node _work/gt/compare_k1.mjs
// 目录约定：_work/gt/prefill/<图号>.csv（预填）  _work/gt/k1/<图号>.csv（复核）
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const prefillDir = path.join(root, '_work', 'gt', 'prefill');
const k1Dir = path.join(root, '_work', 'gt', 'k1');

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
        } else {
          quoted = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (c !== '\r') {
      field += c;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.trim());
  return rows
    .slice(1)
    .filter((r) => r.some((v) => v.trim() !== ''))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()])));
}

/** 值归一：小数逗号→点、×/x 统一、去空白、小写。Ra 6,3 与 Ra 6.3 视为同一值。 */
const normVal = (v) =>
  String(v ?? '')
    .replace(/(\d),(\d)/g, '$1.$2')
    .replace(/[×xX]/g, 'x')
    .replace(/\s+/g, '')
    .toLowerCase();

const num = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  const s = String(v).replace(/,/g, '').trim();
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

const f3 = (x) => (x === null ? '' : Number(x).toFixed(3));
/** 偏差：空与 0 视为同一含义（未注公差 = 0 偏差） */
const tolF = (x) => f3(num(x) ?? 0);

/** 预填里同一尺寸被写了两遍时折叠成一行（多重性只算一次），返回折叠数 */
function dedupeDim(rows) {
  const seen = new Set();
  const out = [];
  let removed = 0;
  for (const r of rows) {
    if (r.field_key !== 'dimension') {
      out.push(r);
      continue;
    }
    const k = `${normVal(r.truth_value)}|${tolF(r.tol_upper)}|${tolF(r.tol_lower)}`;
    if (seen.has(k)) {
      removed++;
      continue;
    }
    seen.add(k);
    out.push(r);
  }
  return { rows: out, removed };
}

/** 尺寸对齐键：优先用 名义值+上下偏差，退化到归一后的文本 */
const dimKeys = (r) => {
  const keys = [];
  const n = num(r.truth_num);
  if (n !== null) keys.push(`d:${f3(n)}|${tolF(r.tol_upper)}|${tolF(r.tol_lower)}`);
  const t = normVal(r.truth_value);
  if (t) keys.push(`v:${t}`);
  return keys;
};

function diffRow(a, b) {
  const diffs = [];
  if (normVal(a.presence) !== normVal(b.presence)) diffs.push(`presence ${a.presence || '∅'} → ${b.presence || '∅'}`);
  if (f3(num(a.truth_num)) !== f3(num(b.truth_num))) diffs.push(`数值 ${a.truth_num || '∅'} → ${b.truth_num || '∅'}`);
  for (const k of ['tol_upper', 'tol_lower', 'unit']) {
    if (normVal(a[k]) !== normVal(b[k])) diffs.push(`${k} ${a[k] || '∅'} → ${b[k] || '∅'}`);
  }
  const textOnly = diffs.length === 0 && normVal(a.truth_value) !== normVal(b.truth_value);
  return { diffs, textOnly };
}

if (!fs.existsSync(k1Dir) || fs.readdirSync(k1Dir).filter((f) => f.endsWith('.csv')).length === 0) {
  console.log(`没有找到复核文件：${path.relative(root, k1Dir)}\\*.csv`);
  console.log('先在新对话里用 k1-reviewer 技能完成复核，再把结果写入该目录。');
  process.exit(0);
}

let totalSame = 0;
let totalDiff = 0;

for (const file of fs.readdirSync(k1Dir).filter((f) => f.endsWith('.csv'))) {
  const review = readCsv(path.join(k1Dir, file));
  if (review.length === 0) {
    console.log(`\n[${file}] 复核文件为空，跳过`);
    continue;
  }
  const prefillFile = path.join(prefillDir, file);
  if (!fs.existsSync(prefillFile)) {
    console.log(`\n[${file}] 缺少对应的预填文件 ${path.relative(root, prefillFile)}，无法比对`);
    continue;
  }
  const rawPrefill = readCsv(prefillFile);
  const { rows: prefill, removed: dupRemoved } = dedupeDim(rawPrefill);

  // 非尺寸行按 field_key 对齐（两侧 seq 分配规则可能不同）
  const fixedP = new Map();
  const dimP = new Map();
  for (const r of prefill) {
    if (r.field_key === 'dimension') {
      for (const k of dimKeys(r)) if (!dimP.has(k)) dimP.set(k, r);
    } else if (!fixedP.has(r.field_key)) {
      fixedP.set(r.field_key, r);
    }
  }

  const rows = [];
  const textDiffs = [];
  const consumed = new Set();
  let dupReview = 0;
  let same = 0;
  let byValue = 0;

  for (const r of review) {
    let p = null;
    if (r.field_key === 'dimension') {
      const dk = dimKeys(r).find((k) => k.startsWith('d:'));
      if (dk && consumed.has(dk)) {
        rows.push([r.seq, r.field_key, '（预填已对齐同尺寸）', `${r.presence || '∅'} ${r.truth_value}`, '复核重复行']);
        dupReview++;
        continue;
      }
      if (dk) consumed.add(dk);
      for (const k of dimKeys(r)) {
        if (dimP.has(k)) {
          p = dimP.get(k);
          for (const kk of dimKeys(p)) dimP.delete(kk);
          byValue++;
          break;
        }
      }
    } else {
      p = fixedP.get(r.field_key) ?? null;
      if (p) fixedP.delete(r.field_key);
    }

    if (!p) {
      rows.push([r.seq, r.field_key, '（预填无对应行）', `${r.presence || '∅'} ${r.truth_value}`, '仅复核有']);
      totalDiff++;
      continue;
    }
    const { diffs, textOnly } = diffRow(p, r);
    if (diffs.length === 0) {
      same++;
      totalSame++;
      if (textOnly) textDiffs.push([r.seq, r.field_key, `${p.truth_value}`, `${r.truth_value}`]);
    } else {
      totalDiff++;
      rows.push([
        r.seq,
        r.field_key,
        `${p.presence || '∅'} ${p.truth_value}`,
        `${r.presence || '∅'} ${r.truth_value}`,
        diffs.join('；'),
      ]);
    }
  }

  // 预填里剩下的行（复核未覆盖，例如非 K1 字段）。同一行可能挂在多个对齐键下，按对象去重。
  const leftoverRows = new Set([...fixedP.values(), ...dimP.values()]);
  const leftovers = [...leftoverRows].map((p) => [p.seq, p.field_key, `${p.presence || '∅'} ${p.truth_value}`]);
  for (const [seq, key, val] of leftovers) {
    rows.push([seq, key, val, '（复核未覆盖）', '仅预填有']);
  }

  console.log(
    `\n[${file}] 复核 ${review.length} 行 / 预填 ${rawPrefill.length} 行${
      dupRemoved > 0 ? `（折叠重复尺寸 ${dupRemoved} 行）` : ''
    }；按值对齐 ${byValue} 行`
  );
  if (same === 0 && rows.length === 0) {
    console.log('  全部一致');
  } else if (rows.length === 0) {
    console.log(`  全部一致（${same} 行）`);
  } else {
    const header = ['seq', 'field_key', '预填', '复核', '差异'];
    const width = header.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
    const line = (cells) => cells.map((c, i) => String(c).padEnd(width[i])).join(' | ');
    console.log('  ' + line(header));
    console.log('  ' + width.map((w) => '-'.repeat(w)).join('-+-'));
    for (const r of rows) console.log('  ' + line(r));
  }
  if (textDiffs.length > 0) {
    console.log(`  文本差异（数值/公差/单位一致，仅写法不同，不计入分歧）：${textDiffs.length} 行`);
    for (const [seq, key, a, b] of textDiffs) console.log(`    seq=${seq} ${key}: "${a}" ↔ "${b}"`);
  }
  console.log(`  小计：一致 ${same} 行，分歧/未覆盖 ${rows.length - dupReview} 行，复核重复行 ${dupReview} 行`);
}

console.log(`\n合计：一致 ${totalSame} 行，分歧/未覆盖 ${totalDiff} 行`);
console.log('尺寸已按 名义值+偏差 对齐，小数逗号与点视为同一值；仍列为分歧的需人工看 evidence 裁决。');
