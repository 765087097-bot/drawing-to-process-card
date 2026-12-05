/**
 * 识别准确率评分：K1 严格准确率 / 全字段严格准确率 / 漏检率 / 编造率。
 *
 * 原则：
 *   - 只读 GT CSV 与系统“原始识别值”，不读 corrected_value，避免把人工修正算成模型功劳。
 *   - 尺寸按公称值匹配，不依赖抽取顺序。
 *   - 所有指标都打印分母；没有样本时显示“—”，不补 0。
 *
 * 用法：
 *   node _work/gt/score_accuracy.mjs --check   只检查标注完整性与 AI 覆盖
 *   node _work/gt/score_accuracy.mjs           打分并写 accuracy_result.json
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const gtDir = path.join(root, '_work/gt');
const checkOnly = process.argv.includes('--check');

const env = {};
for (const line of fs.readFileSync(path.join(root, 'web/.env.local'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}

function parseCsv(text) {
  const s = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cur = '';
  let inQuote = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuote) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQuote = false;
      } else cur += c;
    } else if (c === '"') inQuote = true;
    else if (c === ',') {
      row.push(cur);
      cur = '';
    } else if (c === '\n') {
      row.push(cur);
      rows.push(row);
      row = [];
      cur = '';
    } else if (c !== '\r') cur += c;
  }
  if (cur.length || row.length) {
    row.push(cur);
    rows.push(row);
  }
  if (!rows.length) return [];
  const header = rows.shift().map((h) => h.trim());
  return rows
    .filter((r) => r.some((x) => String(x).trim() !== ''))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, String(r[i] ?? '').trim()])));
}

function normText(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).normalize('NFKC').replace(/\s+/g, '').toUpperCase();
  return s || null;
}

let synonymGroups = [];
try {
  const raw = JSON.parse(fs.readFileSync(path.join(gtDir, 'synonyms.json'), 'utf8'));
  if (Array.isArray(raw)) synonymGroups = raw.filter((g) => Array.isArray(g) && g.length > 1);
} catch {
  synonymGroups = [];
}
function canonText(v) {
  const n = normText(v);
  if (!n) return null;
  for (const g of synonymGroups) {
    if (g.map(normText).includes(n)) return normText(g[0]);
  }
  return n;
}

function normUnit(u) {
  const s = String(u ?? '').normalize('NFKC').trim().toLowerCase();
  if (['mm', '毫米', 'millimeter', 'millimetre'].includes(s)) return 'mm';
  if (['um', 'μm', 'µm', '微米'].includes(s)) return 'μm';
  if (['in', 'inch', '英寸', '"'].includes(s)) return 'inch';
  return s || null;
}

const num = (v) => {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const eqNum = (a, b) => (a === null && b === null ? true : a !== null && b !== null && Math.abs(a - b) < 1e-6);

function dimEqual(g, a) {
  return (
    eqNum(num(g.truth_num), num(a.value_num)) &&
    eqNum(num(g.tol_upper), num(a.tol_upper)) &&
    eqNum(num(g.tol_lower), num(a.tol_lower)) &&
    normUnit(g.unit) === normUnit(a.unit)
  );
}
function tolDistance(g, a) {
  const pairs = [
    [num(g.tol_upper), num(a.tol_upper)],
    [num(g.tol_lower), num(a.tol_lower)],
  ];
  let d = 0;
  for (const [x, y] of pairs) {
    if (x === null && y === null) continue;
    if (x === null || y === null) d += 1000;
    else d += Math.abs(x - y);
  }
  return d;
}

const files = fs.readdirSync(gtDir).filter((f) => f.toLowerCase().endsWith('.csv')).sort();
if (!files.length) {
  console.log('没有找到 GT CSV。先运行：node _work/gt/make_templates.mjs');
  process.exit(1);
}

const results = [];
const allMismatches = [];
let fatal = 0;
let incompleteTotal = 0;
let filesChecked = 0;

for (const file of files) {
  const rows = parseCsv(fs.readFileSync(path.join(gtDir, file), 'utf8'));
  if (!rows.length) continue;
  filesChecked++;
  const drawingId = rows[0].drawing_id;
  const drawingNo = rows[0].drawing_no || file;

  console.log(`\n===== ${file} | ${drawingNo} =====`);

  const errors = [];
  let incomplete = 0;
  const seenFixed = new Set();
  const seenDimSeq = new Set();

  for (const [i, r] of rows.entries()) {
    const lineNo = i + 2;
    const presence = (r.presence || '').toLowerCase();
    if (!['present', 'absent', 'illegible', ''].includes(presence)) {
      errors.push(`第 ${lineNo} 行 presence 非法：${r.presence}`);
      continue;
    }
    if (!presence) {
      incomplete++;
      continue;
    }
    if (r.field_key === 'dimension') {
      if (seenDimSeq.has(r.seq)) errors.push(`第 ${lineNo} 行尺寸 seq 重复：${r.seq}`);
      seenDimSeq.add(r.seq);
      if (presence === 'present' && num(r.truth_num) === null) {
        errors.push(`第 ${lineNo} 行尺寸缺少 truth_num`);
      }
    } else {
      if (seenFixed.has(r.field_key)) errors.push(`第 ${lineNo} 行字段重复：${r.field_key}`);
      seenFixed.add(r.field_key);
      if (presence === 'present' && !canonText(r.truth_value)) {
        errors.push(`第 ${lineNo} 行 ${r.field_key} 缺少 truth_value`);
      }
      if (presence === 'absent' && canonText(r.truth_value)) {
        errors.push(`第 ${lineNo} 行 ${r.field_key} 标了 absent 却填了值`);
      }
    }
  }

  if (!drawingId) errors.push('缺少 drawing_id');

  let aiRows = [];
  if (drawingId) {
    const res = await fetch(
      `${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/drawing_fields?drawing_id=eq.${drawingId}` +
        `&select=field_key,seq,field_value,corrected_value,value_num,tol_upper,tol_lower,unit,review_status` +
        `&order=seq`,
      {
        headers: {
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
          Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        },
      }
    );
    if (!res.ok) errors.push(`读取识别字段失败：${res.status} ${await res.text()}`);
    else aiRows = await res.json();
  }

  const aiFixed = new Map();
  for (const a of aiRows) {
    if (a.field_key === 'dimension') continue;
    const prev = aiFixed.get(a.field_key);
    if (!prev || (!prev.field_value && a.field_value)) aiFixed.set(a.field_key, a);
  }
  const aiDims = aiRows.filter((a) => a.field_key === 'dimension' && a.value_num !== null);

  const aiUncovered = [...aiFixed.keys()].filter((k) => !rows.some((r) => r.field_key === k));

  if (checkOnly) {
    console.log(`已标注 ${rows.length - incomplete} / ${rows.length}，未标注 ${incomplete}`);
    console.log(`识别字段 ${aiFixed.size} 个固定字段 + ${aiDims.length} 个尺寸`);
    if (aiUncovered.length) console.log(`AI 字段未被 GT 覆盖：${aiUncovered.join(', ')}`);
    if (errors.length) {
      for (const e of errors) console.log(`ERROR  ${e}`);
      fatal += errors.length;
    }
    if (incomplete) console.log(`尚未标注 ${incomplete} 行`);
    incompleteTotal += incomplete;
    continue;
  }

  const scored = [];

  for (const r of rows) {
    const presence = (r.presence || '').toLowerCase();
    if (presence !== 'present' && presence !== 'absent') continue;
    if (r.field_key === 'dimension') continue;

    const isKey = (r.is_key || '').toUpperCase() === 'Y';
    const a = aiFixed.get(r.field_key);
    const aiVal = a?.field_value ?? null;

    if (presence === 'present') {
      if (!aiVal) {
        scored.push({ presence, isKey, outcome: 'miss', key: r.field_key, gt: r.truth_value, ai: null });
      } else if (canonText(r.truth_value) === canonText(aiVal)) {
        scored.push({ presence, isKey, outcome: 'correct', key: r.field_key });
      } else {
        scored.push({ presence, isKey, outcome: 'wrong', key: r.field_key, gt: r.truth_value, ai: aiVal });
      }
    } else {
      if (aiVal) {
        scored.push({ presence, isKey, outcome: 'hallucination', key: r.field_key, gt: null, ai: aiVal });
      } else {
        scored.push({ presence, isKey, outcome: 'correct', key: r.field_key });
      }
    }
  }

  const gtDims = rows.filter((r) => r.field_key === 'dimension' && (r.presence || '').toLowerCase() === 'present');
  const usedAiDims = new Set();
  for (const g of gtDims) {
    const target = num(g.truth_num);
    let best = null;
    let bestScore = Infinity;
    for (const a of aiDims) {
      if (usedAiDims.has(a)) continue;
      if (!eqNum(target, num(a.value_num))) continue;
      const d = tolDistance(g, a);
      if (d < bestScore) {
        best = a;
        bestScore = d;
      }
    }
    const isKey = (g.is_key || '').toUpperCase() === 'Y';
    if (!best) {
      scored.push({ presence: 'present', isKey, outcome: 'miss', key: `dimension ${g.truth_num}`, gt: g.truth_num, ai: null });
    } else {
      usedAiDims.add(best);
      const ok = dimEqual(g, best);
      scored.push({
        presence: 'present',
        isKey,
        outcome: ok ? 'correct' : 'wrong',
        key: `dimension ${g.truth_num}`,
        gt: `${g.truth_num} ${g.tol_upper || ''}/${g.tol_lower || ''} ${g.unit || ''}`.trim(),
        ai: `${best.value_num} ${best.tol_upper ?? ''}/${best.tol_lower ?? ''} ${best.unit ?? ''}`.trim(),
      });
    }
  }
  const extraDims = aiDims.filter((a) => !usedAiDims.has(a));

  const labeled = scored.length;
  const strictCorrect = scored.filter((s) => s.outcome === 'correct').length;
  const k1 = scored.filter((s) => s.isKey);
  const k1Correct = k1.filter((s) => s.outcome === 'correct').length;
  const present = scored.filter((s) => s.presence === 'present');
  const misses = present.filter((s) => s.outcome === 'miss').length;
  const absentFixed = scored.filter((s) => s.presence === 'absent');
  const hallucinations = absentFixed.filter((s) => s.outcome === 'hallucination').length;

  const pct = (n, d) => (d ? `${((n * 100) / d).toFixed(1)}%` : '—');
  const stat = (n, d) => `${n}/${d} = ${pct(n, d)}`;

  console.log(`已标注 ${labeled}（present ${present.length} / absent ${absentFixed.length} / 未标注 ${incomplete}）`);
  console.log(`K1 严格准确率：${stat(k1Correct, k1.length)}`);
  console.log(`全字段严格准确率：${stat(strictCorrect, labeled)}`);
  console.log(`漏检率：${stat(misses, present.length)}`);
  console.log(`编造率：${stat(hallucinations, absentFixed.length)}`);
  console.log(`多余尺寸：${extraDims.length}${extraDims.length ? `（${extraDims.map((a) => a.value_num).join(', ')}）` : ''}`);

  for (const e of errors) console.log(`ERROR  ${e}`);
  fatal += errors.length;
  incompleteTotal += incomplete;

  const mismatches = scored.filter((s) => s.outcome !== 'correct');
  for (const m of mismatches) {
    allMismatches.push({ drawing: drawingNo, file, ...m });
  }
  for (const a of extraDims) {
    allMismatches.push({
      drawing: drawingNo,
      file,
      outcome: 'extra_dimension',
      key: `dimension ${a.value_num}`,
      ai: `${a.value_num} ${a.tol_upper ?? ''}/${a.tol_lower ?? ''} ${a.unit ?? ''}`.trim(),
    });
  }

  results.push({
    file,
    drawingNo,
    drawingId,
    labeled,
    present: present.length,
    absent: absentFixed.length,
    incomplete,
    k1: { correct: k1Correct, total: k1.length },
    strict: { correct: strictCorrect, total: labeled },
    miss: { count: misses, total: present.length },
    hallucination: { count: hallucinations, total: absentFixed.length },
    extraDimensions: extraDims.length,
  });
}

if (checkOnly) {
  console.log('\n===== 检查汇总 =====');
  console.log(`文件 ${filesChecked} 个；未标注 ${incompleteTotal} 行；错误 ${fatal} 项`);
  if (fatal || incompleteTotal) {
    console.log('标注尚未完成或存在错误，先补齐再打分。');
    process.exit(1);
  }
  console.log('标注完整，可以运行：node _work/gt/score_accuracy.mjs');
  process.exit(0);
}

const sum = (get) => results.reduce((s, r) => s + get(r), 0);
const total = {
  labeled: sum((r) => r.labeled),
  present: sum((r) => r.present),
  absent: sum((r) => r.absent),
  k1Correct: sum((r) => r.k1.correct),
  k1Total: sum((r) => r.k1.total),
  strictCorrect: sum((r) => r.strict.correct),
  strictTotal: sum((r) => r.strict.total),
  misses: sum((r) => r.miss.count),
  missTotal: sum((r) => r.miss.total),
  hallucinations: sum((r) => r.hallucination.count),
  hallucinationTotal: sum((r) => r.hallucination.total),
  extraDimensions: sum((r) => r.extraDimensions),
};

const pct = (n, d) => (d ? `${((n * 100) / d).toFixed(1)}%` : '—');
const stat = (n, d) => `${n}/${d} = ${pct(n, d)}`;

console.log('\n===== 汇总 =====');
console.log(`已标注：${total.labeled}（present ${total.present} / absent ${total.absent}）`);
console.log(`K1 严格准确率：${stat(total.k1Correct, total.k1Total)}`);
console.log(`全字段严格准确率：${stat(total.strictCorrect, total.strictTotal)}`);
console.log(`漏检率：${stat(total.misses, total.missTotal)}`);
console.log(`编造率：${stat(total.hallucinations, total.hallucinationTotal)}`);
console.log(`多余尺寸：${total.extraDimensions}`);
if (incompleteTotal) console.log(`注意：仍有 ${incompleteTotal} 行未标注，未计入分母。`);
if (total.labeled < 30) console.log('注意：样本量很小，只能报原始计数，不要下百分比结论。');

if (allMismatches.length) {
  console.log('\n===== 差异清单（最多 40 条）=====');
  for (const m of allMismatches.slice(0, 40)) {
    const label =
      m.outcome === 'miss'
        ? '漏检'
        : m.outcome === 'wrong'
          ? '值错误'
          : m.outcome === 'hallucination'
            ? '编造'
            : '多余尺寸';
    console.log(`[${label}] ${m.drawing} ${m.key}${m.gt ? ` | GT=${m.gt}` : ''}${m.ai ? ` | AI=${m.ai}` : ''}`);
  }
}

fs.writeFileSync(
  path.join(gtDir, 'accuracy_result.json'),
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      metric: 'K1 strict / all strict / miss / hallucination',
      drawings: results,
      total,
      mismatches: allMismatches,
    },
    null,
    2
  ),
  'utf8'
);
console.log('\n明细已写入 _work/gt/accuracy_result.json');
