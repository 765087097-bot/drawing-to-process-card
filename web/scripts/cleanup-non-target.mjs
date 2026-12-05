#!/usr/bin/env node
/**
 * 库内非目标品类清理（只做法兰盘口径）
 *
 * 背景：项目口径收窄为「只做法兰盘」，但两库里混着螺套 / 轴套 / 连接板 / 上传测试残留，
 * 导致相似检索同族为空、演示页点出不存在的品类、指标口径说不清。
 *
 * 做法（可回滚）：
 *   1) 复用 data-inventory.mjs 的判定规则，把非法兰盘图纸挑出来（也可用 --ids 指定）
 *   2) 先把相关行整体拉下来存成 JSON 备份（web/data/backup/cleanup_<env>_<date>.json）
 *   3) 按 子表 → 卡 → 图纸 的顺序 DELETE，DELETE 时带 return=representation，删掉的行随响应再存一份
 *   4) 删完重新统计，打印剩余品类分布
 *
 * 用法：
 *   node scripts/cleanup-non-target.mjs --env=dev --dry-run
 *   node scripts/cleanup-non-target.mjs --env=dev
 *   node scripts/cleanup-non-target.mjs --env=prod
 *   node scripts/cleanup-non-target.mjs --env=prod --keep=YD97G-03-01-02-01-02   # 某条先留着
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const DATE = '20261203';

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

function classify(drawingNo, partName) {
  const name = (partName ?? '').trim();
  const no = (drawingNo ?? '').trim();
  if (!no && !name) return '测试残留（无图号）';
  if (/法兰盘|flange/i.test(name)) return '法兰盘';
  if (/^FLG-/i.test(no)) return '法兰盘';
  if (/BUSHING|螺套|Insert/i.test(name) || /^(BD-|RJ-|DWG-000)/i.test(no)) return '螺套';
  if (/轴套/i.test(name)) return '轴套';
  if (/连接板/i.test(name)) return '连接板';
  if (!name) return '零件名缺失（待定）';
  return `其他：${name}`;
}

const args = process.argv.slice(2);
const envName = (args.find((a) => a.startsWith('--env=')) ?? '--env=dev').split('=')[1];
const dry = args.includes('--dry-run');
const keepList = args
  .filter((a) => a.startsWith('--keep='))
  .map((a) => a.split('=')[1]);

const conf = {
  dev: { label: '开发库', file: '.env.development.local' },
  prod: { label: '生产库', file: '.env.local' },
}[envName];
if (!conf) throw new Error(`未知 --env=${envName}（dev / prod）`);

const env = loadEnv([conf.file, '.env']);
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error('缺 NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
const projectRef = new URL(url).hostname.split('.')[0];

const H = { apikey: key, Authorization: `Bearer ${key}`, 'User-Agent': 'curl/8.5.0' };
const HJSON = { ...H, 'Content-Type': 'application/json' };

async function get(p) {
  const r = await fetch(`${url}/rest/v1${p}`, { headers: H });
  if (!r.ok) throw new Error(`GET ${p} → ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

async function del(p) {
  const r = await fetch(`${url}/rest/v1${p}`, {
    method: 'DELETE',
    headers: { ...HJSON, Prefer: 'return=representation' },
  });
  if (!r.ok) throw new Error(`DELETE ${p} → ${r.status} ${(await r.text()).slice(0, 300)}`);
  const t = await r.text();
  return t ? JSON.parse(t) : [];
}

const inList = (ids) => `in.(${ids.map((x) => `"${x}"`).join(',')})`;

console.log(`\n=== ${conf.label} ${projectRef} ===`);
const drawings = await get('/drawings?select=*&order=created_at');
const cards = await get('/process_cards?select=*&order=created_at');

const rows = drawings.map((d) => ({ ...d, category: classify(d.drawing_no, d.part_name) }));
const targets = rows.filter((r) => r.category !== '法兰盘' && !keepList.includes(r.drawing_no));
const keepDrawingIds = new Set(rows.filter((r) => r.category !== '法兰盘' && keepList.includes(r.drawing_no)).map((r) => r.id));
const targetDrawings = new Set(targets.map((r) => r.id));
const targetCards = cards.filter((c) => targetDrawings.has(c.drawing_id));
const draftOnlyCards = cards.filter((c) => !drawings.some((d) => d.id === c.drawing_id)); // 孤儿卡

console.log(`图纸 ${rows.length} 张 / 卡 ${cards.length} 张`);
console.log(`待删：图纸 ${targets.length} 张 / 卡 ${targetCards.length + draftOnlyCards.length} 张`);
for (const r of targets) console.log(`  · ${String(r.drawing_no ?? '(空)').padEnd(22)} ${r.category}`);
if (draftOnlyCards.length) console.log(`  · 孤儿卡 ${draftOnlyCards.length} 张：${draftOnlyCards.map((c) => c.card_no).join(', ')}`);

if (!targets.length && !draftOnlyCards.length) {
  console.log('没有需要清理的数据。');
  process.exit(0);
}

const dIds = targets.map((r) => r.id);
const cIds = [...targetCards, ...draftOnlyCards].map((c) => c.id);

// ---- 备份 ----
const [fields, steps, signoffs, stepEdits, aiLogs] = await Promise.all([
  dIds.length ? get(`/drawing_fields?select=*&drawing_id=${inList(dIds)}`) : [],
  cIds.length ? get(`/process_steps?select=*&card_id=${inList(cIds)}`) : [],
  cIds.length ? get(`/card_signoffs?select=*&card_id=${inList(cIds)}`).catch(() => []) : [],
  cIds.length ? get(`/step_edits?select=*&card_id=${inList(cIds)}`).catch(() => []) : [],
  dIds.length ? get(`/ai_logs?select=*&drawing_id=${inList(dIds)}`).catch(() => []) : [],
]);

const backup = {
  date: DATE,
  env: envName,
  label: conf.label,
  projectRef,
  reason: '只做法兰盘口径：清理非目标品类（螺套/轴套/连接板/上传测试残留）',
  drawings: targets,
  process_cards: [...targetCards, ...draftOnlyCards],
  drawing_fields: fields,
  process_steps: steps,
  card_signoffs: signoffs,
  step_edits: stepEdits,
  ai_logs: aiLogs,
  keptDrawingIds: [...keepDrawingIds],
};

const outDir = path.join(webRoot, 'data', 'backup');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, `cleanup_${envName}_${DATE}.json`);
fs.writeFileSync(outFile, JSON.stringify(backup, null, 2), 'utf8');
console.log(
  `备份：${path.relative(webRoot, outFile)}（图纸 ${targets.length}｜字段 ${fields.length}｜卡 ${cIds.length}｜步骤 ${steps.length}｜签审 ${signoffs.length}｜步骤修订 ${stepEdits.length}｜AI 日志 ${aiLogs.length}）`,
);

if (dry) {
  console.log('\n--dry-run：只备份，未删除。');
  process.exit(0);
}

// ---- 删除（子表 → 卡 → 图纸）----
const trace = {};
if (cIds.length) {
  trace.step_edits = (await del(`/step_edits?card_id=${inList(cIds)}`)).length;
  trace.card_signoffs = (await del(`/card_signoffs?card_id=${inList(cIds)}`)).length;
  trace.process_steps = (await del(`/process_steps?card_id=${inList(cIds)}`)).length;
  trace.process_cards = (await del(`/process_cards?id=${inList(cIds)}`)).length;
}
if (dIds.length) {
  trace.drawing_fields = (await del(`/drawing_fields?drawing_id=${inList(dIds)}`)).length;
  trace.drawings = (await del(`/drawings?id=${inList(dIds)}`)).length;
}

// 把「实际删掉的行」再补一份，防止备份不一致
backup.deletedResponse = trace;
fs.writeFileSync(outFile, JSON.stringify(backup, null, 2), 'utf8');

console.log('\n已删除：');
for (const [k, v] of Object.entries(trace)) console.log(`  ${k.padEnd(16)} ${v}`);

// ---- 复核 ----
const after = {
  drawings: (await get('/drawings?select=id,drawing_no,part_name')).map((d) => ({
    ...d,
    category: classify(d.drawing_no, d.part_name),
  })),
  cards: await get('/process_cards?select=id,card_no,drawing_id'),
  fields: await get('/drawing_fields?select=id,drawing_id'),
};
const byCat = {};
for (const d of after.drawings) {
  byCat[d.category] = byCat[d.category] ?? { drawings: 0, fields: 0, cards: 0 };
  byCat[d.category].drawings += 1;
  byCat[d.category].fields += after.fields.filter((f) => f.drawing_id === d.id).length;
  byCat[d.category].cards += after.cards.filter((c) => c.drawing_id === d.id).length;
}
console.log('\n复核（清理后）：');
for (const [cat, s] of Object.entries(byCat)) console.log(`  ${cat.padEnd(18)} 图纸 ${s.drawings}｜字段 ${s.fields}｜卡 ${s.cards}`);
const leftOver = after.drawings.filter((d) => d.category !== '法兰盘');
console.log(leftOver.length ? `  ⚠ 仍剩非法兰盘 ${leftOver.length} 张：${leftOver.map((d) => d.drawing_no ?? '(空)').join(', ')}` : '  ✅ 已无任何非法兰盘图纸');
