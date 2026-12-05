#!/usr/bin/env node
/**
 * 真人审单批次清单 + 逐卡预检
 *
 * 为什么要有它：真人签审最贵的是"找问题"的时间，不是点击。
 * 这个脚本把每张卡要补什么、要确认哪几条规则、缺几道工时全部先算出来，
 * 人只需要判断"同意/不同意"，不用自己在页面上逐条翻。
 *
 * 只读，不改库。输出：
 *   docs\真人审单批次_v1.md   —— 按难度排序的批次清单（给工艺员照着做）
 *   web\data\真人审单批次_v1.csv —— 同样内容的表格版
 *
 * 用法：node scripts/human-signoff-plan.mjs [--env=prod] [--limit=30]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const projRoot = path.resolve(webRoot, '..');
const args = process.argv.slice(2);
const argOf = (n, d = '') => (args.find((a) => a.startsWith(`--${n}=`)) ?? `--${n}=${d}`).split('=').slice(1).join('=');
const envName = argOf('env', 'prod');
const limit = Number(argOf('limit', '30'));

function loadEnv(file) {
  const out = {};
  const p = path.join(webRoot, file);
  if (!fs.existsSync(p)) return out;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

const env = loadEnv(envName === 'dev' ? '.env.development.local' : '.env.local');
const SB = env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'User-Agent': 'curl/8.5.0' };
const get = async (p) => {
  const r = await fetch(`${SB}/rest/v1${p}`, { headers: H });
  if (!r.ok) throw new Error(`GET ${p} ${r.status}`);
  return r.json();
};

const cards = await get(
  '/process_cards?select=id,card_no,status,drawing_id,blocked_count,warn_count,rule_check,created_at&order=card_no&limit=200'
);
const drawings = await get('/drawings?select=id,drawing_no,part_name,drawing_version');
const dByI = new Map(drawings.map((d) => [d.id, d]));
const steps = await get('/process_steps?select=card_id,seq,step_no,step_name,unit_time_min,setup_time_min,step_status,inspection_item,basis_type');
const byCard = new Map();
for (const s of steps) {
  const a = byCard.get(s.card_id) ?? [];
  a.push(s);
  byCard.set(s.card_id, a);
}

const rows = [];
for (const c of cards) {
  const st = byCard.get(c.id) ?? [];
  if (!st.length) continue;
  const rc = c.rule_check ?? {};
  const items = rc.items ?? [];
  const skips = items.filter((i) => i.status === 'SKIP');
  const blocked = items.filter((i) => i.status === 'BLOCK');
  const noTime = st.filter((s) => s.unit_time_min === null || s.unit_time_min === undefined);
  const draft = st.filter((s) => s.step_status === 'draft');
  const noInspect = st.filter((s) => !s.inspection_item);
  const d = dByI.get(c.drawing_id) ?? {};
  rows.push({
    cardId: c.id,
    cardNo: c.card_no,
    drawingNo: d.drawing_no ?? '',
    partName: d.part_name ?? '',
    version: d.drawing_version ?? '',
    status: c.status,
    steps: st.length,
    noTime: noTime.length,
    draft: draft.length,
    noInspect: noInspect.length,
    blocked: blocked.length + Number(c.blocked_count ?? 0) - blocked.length,
    skips: skips.map((i) => i.ruleCode).join(' '),
    skipCount: skips.length,
    // 难度 = 缺工时 + 未确认 + 缺检验项 + 无法判定项
    cost: noTime.length + draft.length + noInspect.length + skips.length,
    judgeMinutes: Math.max(2, Math.round((noTime.length + draft.length + skips.length) * 0.7 + 2)),
  });
}

rows.sort((a, b) => a.cost - b.cost);
const batch = rows.slice(0, limit);

const stamp = new Date().toLocaleString('zh-CN', { hour12: false });
const md = [];
md.push('# 真人审单批次（30 张）· 逐卡预检');
md.push('');
md.push(`> 生成：${stamp}｜库：${envName === 'dev' ? '开发库' : '生产库'}｜共 ${rows.length} 张有工序的卡，按难度取前 ${batch.length} 张`);
md.push('> 难度 = 缺工时 + 未确认工序 + 缺检验项 + "无法判定"规则数。数字越小，人越快签完。');
md.push('');
md.push('## 怎么用');
md.push('');
md.push('1. 工艺员账号登录，按顺序打开卡；每张只看"要补什么"这一列，改完、补完、逐条确认，再提交。');
md.push('2. 审核员只看已提交的卡，按 `docs\\角色设定\\2_审核员.md` 三层十二项给结论。');
md.push('3. 主管按 `docs\\角色设定\\3_主管.md` 四件事批。');
md.push('4. 每 5 张跑一次 `node scripts/signoff-progress.mjs` 看真人计数有没有涨。');
md.push('');
md.push('## 批次清单');
md.push('');
md.push('| # | 图号 | 卡号 | 工序 | 缺工时 | 未确认 | 缺检验项 | 无法判定 | 预计人时 | 要补什么 |');
md.push('|---|---|---|---|---|---|---|---|---|---|');
batch.forEach((r, i) => {
  const todo = [];
  if (r.noTime) todo.push(`补 ${r.noTime} 道工时`);
  if (r.draft) todo.push(`确认 ${r.draft} 道工序`);
  if (r.noInspect) todo.push(`补 ${r.noInspect} 道检验项`);
  if (r.skips) todo.push(`确认 ${r.skips}`);
  md.push(
    `| ${i + 1} | ${r.drawingNo} | ${r.cardNo} | ${r.steps} | ${r.noTime} | ${r.draft} | ${r.noInspect} | ${r.skips || '—'} | ${r.judgeMinutes} 分钟 | ${todo.join('；') || '仅复核后提交'} |`
  );
});
const totalMin = batch.reduce((a, r) => a + r.judgeMinutes, 0);
md.push('');
md.push(`合计预计：工艺员 ${(totalMin / 60).toFixed(1)} 小时（30 张）；审核员按每张 3 分钟约 1.5 小时；主管按每张 2 分钟约 1 小时。`);
md.push('');
md.push('## 边界');
md.push('');
md.push('- 本清单只读，不改库；批次里的卡当前可能已是 `locked`（演示签审所致）。真人要签必须先改版（版本+1）或新建批次，见 `docs\\项目状态与欠账_2026-12-04.md`。');
md.push('- 预检不等于审核结论；工艺员仍要按六步核对，审核员仍要按三层十二项判断。');
const mdPath = path.join(projRoot, 'docs', '真人审单批次_v1.md');
fs.writeFileSync(mdPath, md.join('\n'), 'utf8');

const csvHeader = ['序', '图号', '卡号', '状态', '工序数', '缺工时', '未确认', '缺检验项', '无法判定', '预计分钟', 'card_id'];
const csv = [csvHeader.join(',')].concat(
  batch.map((r, i) => [i + 1, r.drawingNo, r.cardNo, r.status, r.steps, r.noTime, r.draft, r.noInspect, `"${r.skips}"`, r.judgeMinutes, r.cardId].join(','))
);
const csvPath = path.join(webRoot, 'data', '真人审单批次_v1.csv');
fs.writeFileSync(csvPath, `\uFEFF${csv.join('\n')}`, 'utf8');

console.log(`有工序的卡 ${rows.length} 张；批次取 ${batch.length} 张`);
console.log(`缺工时合计 ${batch.reduce((a, r) => a + r.noTime, 0)} 道；未确认 ${batch.reduce((a, r) => a + r.draft, 0)} 道；无法判定 ${batch.reduce((a, r) => a + r.skipCount, 0)} 条`);
console.log(`预计工艺员 ${(totalMin / 60).toFixed(1)} 小时`);
console.log(`已写：${mdPath}`);
console.log(`已写：${csvPath}`);
