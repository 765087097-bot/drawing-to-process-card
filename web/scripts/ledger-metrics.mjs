#!/usr/bin/env node
/**
 * 台账「过程指标」自动段
 *
 * 为什么要有这个：台账原来只记「有多少图纸/字段/卡」，全是存量。
 * 评审真正会问的是过程量——AI 出的草稿人工改了多少、每次生成多久多少钱、
 * 三级签审各停多久。这些数据本来就在库里（ai_logs / step_edits / card_signoffs /
 * process_steps），只是没人算过，不用新造表。
 *
 * 口径（写进台账，避免被当成准确率）：
 *   - 草稿人工修改率 = 被人工改过的工序条数 / 有工序的卡里的工序总条数
 *   - 一次合格率     = blocked_count=0 且无“依据待确认”工序的卡 / 有工序的卡
 *   - 检索引用率     = basis_type='history' 的工序 / 有工序的卡里的工序总数
 *   - token/成本     = ai_logs 里同 task 的累加，仅作成本参考（含失败重试）
 *
 * 用法：
 *   node scripts/ledger-metrics.mjs --env=dev
 *   node scripts/ledger-metrics.mjs --env=dev --write-doc --json=data/过程指标_开发库.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const args = process.argv.slice(2);
const argOf = (name, dflt = '') => (args.find((a) => a.startsWith(`--${name}=`)) ?? `--${name}=${dflt}`).split('=').slice(1).join('=');
const envName = argOf('env', 'dev');
const writeDoc = args.includes('--write-doc');
const docPath = path.resolve(webRoot, argOf('doc', '../docs/数据台账_法兰盘_2026-12-03.md'));
const jsonPath = argOf('json', '');

const ENVS = {
  dev: { label: '开发库', file: '.env.development.local' },
  prod: { label: '生产库', file: '.env.local' },
};

function loadEnv(files) {
  const out = {};
  for (const f of files) {
    const p = path.join(webRoot, f);
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      if (/^\s*#/.test(line)) continue;
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return out;
}

const conf = ENVS[envName];
if (!conf) throw new Error('--env 只支持 dev / prod');
const env = loadEnv([conf.file, '.env']);
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
const H = { apikey: key, Authorization: `Bearer ${key}`, 'User-Agent': 'curl/8.5.0' };
const projectRef = new URL(url).hostname.split('.')[0];

const get = async (p) => {
  const r = await fetch(`${url}/rest/v1${p}`, { headers: H });
  if (!r.ok) throw new Error(`GET ${p} ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
};

const [logs, cards, steps, edits, signoffs] = await Promise.all([
  get('/ai_logs?select=id,task,provider,model,status,latency_ms,prompt_tokens,completion_tokens,cost_usd,created_at&order=created_at'),
  get('/process_cards?select=id,card_no,status,blocked_count,warn_count,generated_by_ai,model_used,created_at,locked_at'),
  get('/process_steps?select=id,card_id,basis_type,step_status'),
  get('/step_edits?select=id,card_id,step_id,field,actor,created_at'),
  get('/card_signoffs?select=id,card_id,role,action,actor,created_at&order=created_at'),
]);

const pct = (a, b) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : '—');
const avg = (arr) => (arr.length ? arr.reduce((x, y) => x + y, 0) / arr.length : null);
const quantile = (arr, q) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * q)))];
};

// ---------- 生成 ----------
// 2026-12-04 之前 ai_logs.latency_ms 是在「收到响应头」时算的，body 还在流式输出，
// 于是 20 s 的生成被记成 100 ms。旧值一律不参与耗时统计（<500ms 的 generate/extract 视为旧口径）。
const LATENCY_MIN_MS = 500;
const genLogs = logs.filter((l) => l.task === 'generate');
const okGen = genLogs.filter((l) => l.status === 'ok' || l.status === 'success');
const genLatency = okGen.map((l) => Number(l.latency_ms)).filter((n) => Number.isFinite(n) && n >= LATENCY_MIN_MS);
const legacyLatency = okGen.filter((l) => !(Number(l.latency_ms) >= LATENCY_MIN_MS)).length;
const tokens = genLogs.reduce((a, l) => a + (Number(l.prompt_tokens) || 0) + (Number(l.completion_tokens) || 0), 0);
const cost = genLogs.reduce((a, l) => a + (Number(l.cost_usd) || 0), 0);
const byTask = {};
for (const l of logs) {
  const k = l.task ?? 'other';
  byTask[k] = byTask[k] ?? { n: 0, ok: 0, lat: [] };
  byTask[k].n += 1;
  if (l.status === 'ok' || l.status === 'success') {
    byTask[k].ok += 1;
    if (Number(l.latency_ms) > 0) byTask[k].lat.push(Number(l.latency_ms));
  }
}

// ---------- 卡与工序 ----------
const cardWithSteps = new Set(steps.map((s) => s.card_id));
const basis = { history: 0, field: 0, rule: 0, manual: 0, none: 0, other: 0 };
for (const s of steps) {
  const k = s.basis_type ?? 'other';
  basis[k] = (basis[k] ?? 0) + 1;
}
const editedSteps = new Set(edits.filter((e) => e.step_id).map((e) => e.step_id));
const editedCards = new Set(edits.map((e) => e.card_id));

// 演示脚本（DEMO-* 账号）批量跑出来的记录会污染「修改率」「签审停留」，
// 所以每个比率都同时给「含演示」和「仅真人」两个值，报数用后者。
const isDemoActor = (a) => /^DEMO-/i.test(String(a ?? ''));
const realEdits = edits.filter((e) => !isDemoActor(e.actor));
const realEditedSteps = new Set(realEdits.filter((e) => e.step_id).map((e) => e.step_id));

// 一次合格：无阻断且没有“依据待确认”的工序
const noneByCard = new Map();
for (const s of steps) if (s.basis_type === 'none' || s.basis_type === null) noneByCard.set(s.card_id, (noneByCard.get(s.card_id) ?? 0) + 1);
const firstPass = cards.filter(
  (c) => cardWithSteps.has(c.id) && Number(c.blocked_count ?? 0) === 0 && (noneByCard.get(c.id) ?? 0) === 0
);

// ---------- 签审 ----------
function signoffStats(list) {
  const byCard = new Map();
  for (const s of list) {
    const arr = byCard.get(s.card_id) ?? [];
    arr.push(s);
    byCard.set(s.card_id, arr);
  }
  const submitToReview = [];
  const reviewToApprove = [];
  let rejected = 0;
  for (const arr of byCard.values()) {
    const submit = arr.find((x) => x.role === 'author' && x.action === 'submit');
    const review = arr.find((x) => x.role === 'reviewer' && x.action === 'approve');
    const approve = arr.find((x) => x.role === 'approver' && x.action === 'approve');
    rejected += arr.filter((x) => x.action === 'reject').length;
    if (submit && review) submitToReview.push((new Date(review.created_at) - new Date(submit.created_at)) / 60000);
    if (review && approve) reviewToApprove.push((new Date(approve.created_at) - new Date(review.created_at)) / 60000);
  }
  return { records: list.length, cards: byCard.size, rejected, submitToReview, reviewToApprove };
}

const soAll = signoffStats(signoffs);
const soReal = signoffStats(signoffs.filter((s) => !isDemoActor(s.actor)));

const statusCount = {};
for (const c of cards) statusCount[c.status] = (statusCount[c.status] ?? 0) + 1;

const result = {
  env: envName,
  label: conf.label,
  projectRef,
  generatedAt: new Date().toISOString(),
  generation: {
    calls: genLogs.length,
    ok: okGen.length,
    failRate: genLogs.length ? 1 - okGen.length / genLogs.length : null,
    latencyAvg: avg(genLatency),
    latencyP50: quantile(genLatency, 0.5),
    latencyP95: quantile(genLatency, 0.95),
    latencySamples: genLatency.length,
    legacyLatency,
    tokens,
    tokensPerCall: genLogs.length ? Math.round(tokens / genLogs.length) : null,
    costUsd: cost,
    byTask,
  },
  cards: {
    total: cards.length,
    statusCount,
    withSteps: cardWithSteps.size,
    firstPass: firstPass.length,
    firstPassRate: cardWithSteps.size ? firstPass.length / cardWithSteps.size : null,
    avgBlocked: avg(cards.map((c) => Number(c.blocked_count ?? 0))),
  },
  steps: {
    total: steps.length,
    basis,
    historyShare: steps.length ? basis.history / steps.length : null,
  },
  edits: {
    rows: edits.length,
    cards: editedCards.size,
    steps: editedSteps.size,
    editRate: steps.length ? editedSteps.size / steps.length : null,
    demoRows: edits.length - realEdits.length,
    realRows: realEdits.length,
    realSteps: realEditedSteps.size,
    realEditRate: steps.length ? realEditedSteps.size / steps.length : null,
    byField: edits.reduce((a, e) => {
      a[e.field ?? '(空)'] = (a[e.field ?? '(空)'] ?? 0) + 1;
      return a;
    }, {}),
  },
  signoff: {
    records: signoffs.length,
    cards: soAll.cards,
    rejected: soAll.rejected,
    submitToReviewAvgMin: avg(soAll.submitToReview),
    reviewToApproveAvgMin: avg(soAll.reviewToApprove),
    demoRecords: signoffs.length - soReal.records,
    realRecords: soReal.records,
    realCards: soReal.cards,
    realSubmitToReviewAvgMin: avg(soReal.submitToReview),
    realReviewToApproveAvgMin: avg(soReal.reviewToApprove),
  },
};

const fmtMin = (v) => (v === null || v === undefined ? '—' : v < 90 ? `${v.toFixed(1)} 分钟` : `${(v / 60).toFixed(1)} 小时`);
const fmtSec = (v) => (v === null || v === undefined ? '—' : `${(v / 1000).toFixed(1)} s`);

console.log(`\n=== ${result.label} ${projectRef} ===`);
console.log(`生成 ${genLogs.length} 次（成功 ${okGen.length}，失败率 ${pct(genLogs.length - okGen.length, genLogs.length)}）`);
console.log(`耗时 平均 ${fmtSec(result.generation.latencyAvg)} / p50 ${fmtSec(result.generation.latencyP50)} / p95 ${fmtSec(result.generation.latencyP95)}`);
console.log(`token ${tokens}（约 ${result.generation.tokensPerCall}/次），成本 $${cost.toFixed(4)}`);
console.log(`卡 ${cards.length}：一次合格 ${firstPass.length}（${pct(firstPass.length, cardWithSteps.size)}）`);
console.log(
  `工序 ${steps.length}：依据 history ${basis.history} / field ${basis.field} / none ${basis.none} → 检索引用率 ${pct(
    basis.history,
    steps.length
  )}`
);
console.log(`人工修改 ${edits.length} 条记录、涉及 ${editedSteps.size} 道工序（${pct(editedSteps.size, steps.length)}）；剔除演示 ${realEdits.length} 条 / ${realEditedSteps.size} 道`);
console.log(
  `签审 ${signoffs.length} 条：提交→审核 ${fmtMin(avg(soAll.submitToReview))}，审核→批准 ${fmtMin(avg(soAll.reviewToApprove))}，驳回 ${soAll.rejected} 次；真人 ${soReal.records} 条`
);

if (jsonPath) {
  const out = path.resolve(webRoot, jsonPath);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(result, null, 2), 'utf8');
  console.log(`\n过程指标 JSON：${out}`);
}

function renderBlock(r) {
  const ts = new Date().toLocaleString('zh-CN', { hour12: false });
  // 台账里有多个过程指标段（开发库 / 生产库），用不同的标记名区分，互不覆盖
  const tag = r.env === 'prod' ? 'AUTO:metrics:prod' : 'AUTO:metrics';
  const L = [];
  L.push(`<!-- ${tag}:start -->`);
  L.push(`> 本段由 \`node scripts/ledger-metrics.mjs --env=${r.env} --write-doc\` 于 **${ts}** 生成；口径见本节末尾，数字勿手改。`);
  L.push('');
  L.push(`| 指标 | ${r.label} | 口径 |`);
  L.push('|---|---|---|');
  L.push(
    `| 生成调用 | ${r.generation.calls} 次（成功 ${r.generation.ok}，失败率 ${pct(
      r.generation.calls - r.generation.ok,
      r.generation.calls
    )}） | ai_logs.task=generate |`
  );
  L.push(
    `| 单卡生成耗时 | 平均 ${fmtSec(r.generation.latencyAvg)}，p50 ${fmtSec(r.generation.latencyP50)}，p95 ${fmtSec(
      r.generation.latencyP95
    )}（样本 ${r.generation.latencySamples} 次） | 读完 body 才计时；修口径前的 ${r.generation.legacyLatency} 行不计 |`
  );
  L.push(`| token / 成本 | ${r.generation.tokens}（约 ${r.generation.tokensPerCall}/次）／ $${r.generation.costUsd.toFixed(4)} | 含失败重试 |`);
  L.push(`| 一次合格率 | ${pct(r.cards.firstPass, r.cards.withSteps)}（${r.cards.firstPass}/${r.cards.withSteps}） | 无阻断且无“依据待确认”工序 |`);
  L.push(`| 平均阻断数 | ${r.cards.avgBlocked === null ? '—' : r.cards.avgBlocked.toFixed(2)} | process_cards.blocked_count |`);
  L.push(
    `| 检索引用率 | ${pct(r.steps.basis.history, r.steps.total)}（history ${r.steps.basis.history}／共 ${r.steps.total} 道工序） | basis_type='history' |`
  );
  L.push(
    `| 草稿人工修改率（含演示） | ${pct(r.edits.steps, r.steps.total)}（${r.edits.steps} 道工序／${r.edits.rows} 次改动） | step_edits 去重工序 ÷ 工序总数 |`
  );
  L.push(
    `| 草稿人工修改率（仅真人） | ${pct(r.edits.realSteps, r.steps.total)}（${r.edits.realSteps} 道工序／${r.edits.realRows} 次改动） | 剔除 actor 以 DEMO- 开头的 ${r.edits.demoRows} 条 |`
  );
  L.push(
    `| 提交→审核 | ${fmtMin(r.signoff.realSubmitToReviewAvgMin)} | 仅真人签审（${r.signoff.realRecords} 条记录）；0 条时为 — |`
  );
  L.push(`| 审核→批准 | ${fmtMin(r.signoff.realReviewToApproveAvgMin)} | 同上 |`);
  L.push(`| 驳回次数 | ${r.signoff.rejected} | role 任一 reject |`);
  L.push('');
  L.push(`卡状态分布：${Object.entries(r.cards.statusCount).map(([k, v]) => `${k} ${v}`).join(' / ') || '—'}`);
  L.push('');
  L.push('修改集中在：' + (Object.entries(r.edits.byField).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k} ${v} 次`).join('、') || '—'));
  L.push('');
  L.push('**这些是过程量，不是准确率。** 一次合格率的分母是「有工序的卡」，不是全部卡；它说明草稿拿来就能用的比例，不替代识别字段的严格正确率。');
  L.push('');
  L.push(
    `**演示数据要剔除**：库里 ${r.edits.demoRows} 条 \`step_edits\`、${r.signoff.demoRecords} 条签审来自 \`DEMO-*\` 演示脚本。对外的修改率、停留时长取「仅真人」那两行；真人样本还不够时如实写 0 条，不要用演示值充数。`
  );
  L.push(`<!-- ${tag}:end -->`);
  return L.join('\n');
}

function writeBlock(result) {
  const tag = result.env === 'prod' ? 'AUTO:metrics:prod' : 'AUTO:metrics';
  const block = renderBlock(result);
  const doc = fs.readFileSync(docPath, 'utf8');
  const re = new RegExp(`<!-- ${tag}:start -->[\\s\\S]*?<!-- ${tag}:end -->`);
  if (!re.test(doc)) {
    throw new Error(`台账里没有 ${tag} 标记块；先在对应小节放一对标记`);
  }
  fs.writeFileSync(docPath, doc.replace(re, block), 'utf8');
  console.log(`\n已写入台账过程指标段（${tag}）：${docPath}`);
}

if (writeDoc) writeBlock(result);
