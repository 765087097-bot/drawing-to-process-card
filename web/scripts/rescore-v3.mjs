#!/usr/bin/env node
/**
 * 用口径 v3 重算既有评测明细（不重跑模型）。
 *
 * 为什么要有它：口径从 v2 升到 v3 后，历史结果的「正确/值错/漏识」不能直接复用，
 * 必须用同一套配对与归一规则重算，否则两条链、两批数据的数不可比。
 *
 * 输入：batch_eval.py 产出的 明细.csv（含 truth / pred 原值，不只是 verdict）
 * 输出：同目录 指标_v3.json + 指标_v3.md，并把 v3 指标并入 汇总.json（旧键保留）
 *
 * 用法：
 *   node scripts/rescore-v3.mjs --detail "../AI原生人才计划/法兰盘合成数据集-v1/评测结果/明细.csv"
 *   node scripts/rescore-v3.mjs --detail ... --write    # 写盘（默认只打印）
 */
import fs from 'node:fs';
import path from 'node:path';
import { scoreRows, rates, wilson } from '../lib/eval/v3.mjs';

const DIM_LABELS = new Set(['外径', '内孔', '厚度', '螺栓孔', '孔数', '孔位置度', '分布圆直径', '密封面', '端面跳动', '未注倒角']);

function parseArgs(argv) {
  const out = { detail: '', write: false, label: '' };
  for (let i = 2; i < argv.length; i += 1) {
    const raw = argv[i];
    const eq = raw.indexOf('=');
    const key = eq > 0 ? raw.slice(0, eq) : raw;
    const inline = eq > 0 ? raw.slice(eq + 1) : null;
    const val = () => (inline !== null ? inline : argv[++i]);
    if (key === '--detail') out.detail = val();
    else if (key === '--label') out.label = val();
    else if (key === '--write') out.write = true;
  }
  return out;
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false; }
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  const header = rows.shift().map((h) => h.trim());
  return rows.filter((r) => r.some((v) => v !== '')).map((r) => {
    const o = {};
    header.forEach((h, i) => { o[h] = (r[i] ?? '').trim(); });
    return o;
  });
}

const args = parseArgs(process.argv);
if (!args.detail) {
  console.error('用法: node scripts/rescore-v3.mjs --detail <明细.csv> [--write]');
  process.exit(2);
}
const file = path.resolve(args.detail);
const dir = path.dirname(file);
const raw = parseCsv(fs.readFileSync(file, 'utf8'));

const rows = raw.map((r) => ({
  drawingNo: r.drawing_no,
  label: r.field,
  isDim: DIM_LABELS.has(r.field),
  truthStatus: r.truth_status,
  truth: r.truth,
  pred: r.pred,
}));

const s = scoreRows(rows);
const r = rates(s);
const pct = (v) => (v === null ? null : Math.round(v * 1000) / 10);
const ci = wilson(s.correct, s.present);

const result = {
  口径版本: 'v3',
  明细来源: path.relative(dir, file) || file,
  生成时间: new Date().toISOString(),
  样本图数: s.docs,
  分母: {
    present: s.present,
    产出: s.produced,
    absent: s.absent,
    推定字段_已剔除: s.presumed,
  },
  计数: {
    正确: s.correct,
    值错: s.wrong,
    漏识: s.missing,
    幻觉: s.halluc,
    多余尺寸条目: s.extra,
    其中仅差Φ记法: s.phiOnly,
    文档级全对: s.docAll,
  },
  指标: {
    检测率: pct(r.检测率),
    严格正确率: pct(r.严格正确率),
    严格正确率_95CI: ci ? ci.map((x) => Math.round(x * 1000) / 10) : null,
    精确率: pct(r.精确率),
    召回率: pct(r.召回率),
    漏识率: pct(r.漏识率),
    值错率: pct(r.值错率),
    幻觉率: pct(r.幻觉率),
    负样本正确率: pct(r.负样本正确率),
    文档级全对率: pct(r.文档级全对率),
    F1: (() => {
      const P = r.精确率;
      const R = r.召回率;
      return P && R ? Math.round(((2 * P * R) / (P + R)) * 1000) / 10 : null;
    })(),
  },
};

console.log(`\n=== 口径 v3 重算：${args.label || dir} ===`);
console.log(`样本 ${s.docs} 张 ／ present ${s.present} 条（另剔除推定字段 ${s.presumed} 条）／ 产出 ${s.produced} 条`);
console.log(`严格正确率 ${result.指标.严格正确率}%  95%CI ${result.指标.严格正确率_95CI?.join('–')}  (${s.correct}/${s.present})`);
console.log(`检测率 ${result.指标.检测率}% ｜ 精确率 ${result.指标.精确率}% ｜ F1 ${result.指标.F1}%`);
console.log(`漏识 ${result.指标.漏识率}% ｜ 值错 ${result.指标.值错率}% ｜ 幻觉 ${result.指标.幻觉率}%`);
console.log(`文档级全对 ${result.指标.文档级全对率}%（${s.docAll}/${s.docs}）｜ 多余尺寸条目 ${s.extra} ｜ 仅差Φ记法 ${s.phiOnly}`);

if (args.write) {
  fs.writeFileSync(path.join(dir, '指标_v3.json'), JSON.stringify(result, null, 2), 'utf8');
  const md = [
    '# 指标 v3（口径见 docs/评测口径_v3_对齐规则.md）',
    '',
    `- 样本：${s.docs} 张 / present ${s.present} 条（推定字段 ${s.presumed} 条已剔除）`,
    `- **严格正确率 ${result.指标.严格正确率}%**（95%CI ${result.指标.严格正确率_95CI?.join('–')}）｜检测率 ${result.指标.检测率}%｜精确率 ${result.指标.精确率}%｜F1 ${result.指标.F1}%`,
    `- 漏识 ${result.指标.漏识率}%｜值错 ${result.指标.值错率}%｜幻觉 ${result.指标.幻觉率}%｜文档级全对 ${result.指标.文档级全对率}%`,
    `- 尺寸：多余条目 ${s.extra} 条、其中仅差 Φ 记法 ${s.phiOnly} 条（v3 判正确但单独计数）`,
    '',
    '配对与归一规则：尺寸按归一后多重集合匹配（顺序无关，`n-φd` ≡ `φd×n`）；数量按数值比；真值推定字段单列。文本类仍要求归一等值。',
  ].join('\n');
  fs.writeFileSync(path.join(dir, '指标_v3.md'), md, 'utf8');
  // 并入 汇总.json：旧键（v2 顶层指标、按字段分布）保留不动，只追加 v3 块并改口径标记
  const sumPath = path.join(dir, '汇总.json');
  if (fs.existsSync(sumPath)) {
    const sum = JSON.parse(fs.readFileSync(sumPath, 'utf8'));
    sum.指标版本 = 'v3';
    sum.口径声明 = '主指标以 指标v3 为准（口径见 docs/评测口径_v3_对齐规则.md）；顶层旧键与 按字段 分布仍是 v2 口径，引用时须标注';
    sum.指标v3 = { 分母: result.分母, 计数: result.计数, 指标: result.指标 };
    fs.writeFileSync(sumPath, JSON.stringify(sum, null, 2), 'utf8');
    console.log(`已并入：${sumPath}（顶层 v2 键保留）`);
  }
  console.log(`\n已写：${path.join(dir, '指标_v3.json')}`);
  console.log(`已写：${path.join(dir, '指标_v3.md')}`);
}
