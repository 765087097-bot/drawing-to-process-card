/**
 * 盲标评分：把你填好的盲标表与 AI 原始抽取结果对齐，算字段级准确率。
 * 口径：
 *   - 完全一致（归一化后字符串相等）＝正确
 *   - 尺寸按数值比较，容差 0.5%；带公差时公差也必须一致才算对
 *   - 你填"图上无此项"而 AI 也抽到了值 ＝ 多抽（算错误）
 *   - 你填了值而 AI 留空 ＝ 漏抽（算错误）
 *   - 你留空的行跳过（不计入分母）
 *
 * 用法：node scripts/score-blind.mjs <盲标表.csv> <eval.json>
 */
import fs from 'node:fs';

const [csvPath, jsonPath] = process.argv.slice(2);
if (!csvPath || !jsonPath) {
  console.error('用法：node scripts/score-blind.mjs <盲标表.csv> <eval.json>');
  process.exit(1);
}

function parseCsv(text) {
  const lines = text.replace(/^\ufeff/, '').split(/\r?\n/).filter(Boolean);
  const head = lines[0].match(/("([^"]|"")*"|[^,]*)/g).filter((s) => s !== ',').map((s) => s.replace(/^"|"$/g, '').replace(/""/g, '"'));
  return lines.slice(1).map((line) => {
    const cells = line.match(/("([^"]|"")*"|[^,]*)/g).filter((s) => s !== ',').map((s) => s.replace(/^"|"$/g, '').replace(/""/g, '"'));
    return Object.fromEntries(head.map((h, i) => [h, (cells[i] ?? '').trim()]));
  });
}

const norm = (v) =>
  String(v ?? '')
    .replace(/\s+/g, '')
    .replace(/[（）()【】\[\]]/g, '')
    .replace(/[，,。；;：:]/g, '')
    .replace(/Ø|φ|Φ/g, 'Ø')
    .replace(/[－—–]/g, '-')
    .toUpperCase();

const num = (v) => {
  const m = String(v ?? '').replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
};

const NONE = ['无', '无此项', '图上无', 'N/A', 'NA', '不存在'];

const evalRows = JSON.parse(fs.readFileSync(jsonPath, 'utf8')).rows ?? [];
const byFile = new Map(evalRows.map((r) => [r.file, r.fieldsDetail ?? []]));

let right = 0;
let wrong = 0;
let skipped = 0;
const byClass = { 字段: { right: 0, wrong: 0 }, 尺寸: { right: 0, wrong: 0 } };
const failures = [];

for (const row of parseCsv(fs.readFileSync(csvPath, 'utf8'))) {
  const answer = row['你的答案'];
  if (!answer) {
    skipped += 1;
    continue;
  }
  const detail = byFile.get(row['图纸']) ?? [];
  const idx = Number(row['序号']) - 1;
  const f = detail[idx];
  // 序号是按"非尺寸在前、尺寸在后"重排的，需要按同一规则重建顺序
  const keys = detail.filter((x) => x.key !== 'dimension').slice().sort((a, b) => Number(b.keyField) - Number(a.keyField) || (a.conf ?? 0) - (b.conf ?? 0)).slice(0, 12);
  const dims = detail.filter((x) => x.key === 'dimension').slice(0, 8);
  const target = [...keys, ...dims][idx];
  void f;
  if (!target) {
    skipped += 1;
    continue;
  }

  const said = norm(answer);
  const got = norm(target.value);
  let ok;
  if (NONE.some((n) => said === norm(n))) {
    ok = !got; // 你说没有，AI 也留空 → 对；AI 有值 → 多抽
  } else if (!got) {
    ok = false; // 你填了，AI 没抽到 → 漏抽
  } else if (row['类别'] === '尺寸') {
    const a = num(answer);
    const b = num(target.value);
    ok = a !== null && b !== null ? Math.abs(a - b) <= Math.abs(b) * 0.005 + 1e-9 : said === got;
    // 公差必须一致
    const tol = String(answer).match(/[+\-]\s*\d+(\.\d+)?/g) ?? [];
    if (ok && tol.length) ok = tol.every((t) => got.includes(norm(t)));
  } else {
    ok = said === got || said.includes(got) || got.includes(said);
  }

  const cls = row['类别'];
  if (ok) {
    right += 1;
    byClass[cls].right += 1;
  } else {
    wrong += 1;
    byClass[cls].wrong += 1;
    failures.push({ 图纸: row['图纸'], 类别: cls, 字段名: row['字段名'], 你标: answer, AI: target.value ?? '(空)' });
  }
}

const total = right + wrong;
console.log(`有效样本 ${total} 行（留空跳过 ${skipped} 行）`);
console.log(`字段级准确率：${total ? ((right / total) * 100).toFixed(1) : '—'}%（${right}/${total}）`);
for (const [k, v] of Object.entries(byClass)) {
  const t = v.right + v.wrong;
  if (t) console.log(`  ${k}：${((v.right / t) * 100).toFixed(1)}%（${v.right}/${t}）`);
}
if (failures.length) {
  console.log('\n错例（前 15 条）：');
  for (const f of failures.slice(0, 15)) console.log(`  ${f.图纸} ${f.类别} ${f.字段名}：你标「${f.你标}」/ AI「${f.AI}」`);
}
