#!/usr/bin/env node
/**
 * 真人签审进度看板（只读）
 *
 * 回答一个问题：到今天为止，真人签了几张、还差几张、卡在哪一环。
 * 判定标准：actor 不以 DEMO- 开头才算真人；四个指标（修改率/停留/驳回/一次通过）
 * 都只认真人记录，所以这个脚本是"能不能对外报"的开关。
 *
 * 用法：node scripts/signoff-progress.mjs [--env=prod]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const args = process.argv.slice(2);
const envName = ([...args].find((a) => a.startsWith('--env=')) ?? '--env=prod').split('=')[1];

const loadEnv = (file) => {
  const out = {};
  const p = path.join(webRoot, file);
  if (!fs.existsSync(p)) return out;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
};

const env = loadEnv(envName === 'dev' ? '.env.development.local' : '.env.local');
const SB = env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'User-Agent': 'curl/8.5.0' };
const get = async (p) => (await fetch(`${SB}/rest/v1${p}`, { headers: H })).json();

const [cards, signoffs, edits] = await Promise.all([
  get('/process_cards?select=id,card_no,status,card_version,drawing_id&order=card_no&limit=500'),
  get('/card_signoffs?select=card_id,role,action,actor,created_at&order=created_at&limit=2000'),
  get('/step_edits?select=card_id,actor&limit=5000'),
]);

const isReal = (a) => !/^DEMO-/i.test(String(a ?? ''));
const realSo = signoffs.filter((s) => isReal(s.actor));
const realEd = edits.filter((e) => isReal(e.actor));

const byCard = new Map();
for (const s of realSo) {
  const a = byCard.get(s.card_id) ?? [];
  a.push(s);
  byCard.set(s.card_id, a);
}
const fullChain = [...byCard.values()].filter((arr) => arr.some((s) => s.role === 'author' && s.action === 'submit') && arr.some((s) => s.role === 'reviewer' && s.action === 'approve') && arr.some((s) => s.role === 'approver' && s.action === 'approve'));

const statusCount = {};
for (const c of cards) statusCount[c.status] = (statusCount[c.status] ?? 0) + 1;

console.log(`\n=== 真人签审进度（${envName === 'dev' ? '开发库' : '生产库'}） ===`);
console.log(`签审记录 ${signoffs.length} 条，其中真人 ${realSo.length} 条（提交 ${realSo.filter((s) => s.role === 'author').length}／审核 ${realSo.filter((s) => s.role === 'reviewer').length}／批准 ${realSo.filter((s) => s.role === 'approver').length}）`);
console.log(`走完三级签审的卡：${fullChain.length} 张`);
console.log(`真人 step_edits：${realEd.length} 条（覆盖 ${new Set(realEd.map((e) => e.card_id)).size} 张卡）`);
console.log(`卡状态：${Object.entries(statusCount).map(([k, v]) => `${k} ${v}`).join(' / ')}`);
console.log('');
const need = 30;
const lack = Math.max(0, need - fullChain.length);
console.log(lack === 0 ? '✅ 真人样本已够 n≥30，可以重算过程指标并对外报。' : `⏳ 还差 ${lack} 张真人走完三级签审（目标 ${need}）。`);
if (lack > 0) console.log('   下一步：按 docs\\真人审单批次_v1.md 的顺序做，每 5 张回来看这个数字。');
