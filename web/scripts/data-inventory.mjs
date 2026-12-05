#!/usr/bin/env node
/**
 * 数据台账生成器：把两个库里「图纸 / 工序卡 / 字段 / 步骤 / 签审」按目标品类分堆
 *
 * 为什么需要：项目口径是「只做法兰盘」，但库里混进了螺套（BD-001558、RJ-M36 Insert）、
 * 轴套（DWG-002）、连接板（DWG-003）以及一堆上传测试残留（drawing_no=null）。
 * 混着的后果很实际：相似检索里同族对全是 0、演示页会点出不该出现的件、指标口径说不清。
 *
 * 这个脚本只读不写：输出 JSON 台账 + 一份 Markdown，并按需要打印清理 SQL（不执行）。
 *
 * 用法：
 *   node scripts/data-inventory.mjs                    # 打印两库台账
 *   node scripts/data-inventory.mjs --json data/台账.json
 *   node scripts/data-inventory.mjs --sql              # 额外打印清理 SQL（不执行）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');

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

const args = process.argv.slice(2);
const wantSql = args.includes('--sql');
const jsonOut = (() => {
  const i = args.indexOf('--json');
  return i >= 0 && args[i + 1] ? path.resolve(webRoot, args[i + 1]) : null;
})();

/** 目标品类判定：零件名/图号里出现这些就当法兰盘 */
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

async function inventory(label, envFile) {
  const env = loadEnv([envFile, '.env']);
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const H = { apikey: key, Authorization: `Bearer ${key}`, 'User-Agent': 'curl/8.5.0' };
  const get = async (p) => {
    const r = await fetch(`${url}/rest/v1${p}`, { headers: H });
    if (!r.ok) throw new Error(`${p} HTTP ${r.status} ${(await r.text()).slice(0, 120)}`);
    return r.json();
  };

  const [drawings, cards, fields, steps] = await Promise.all([
    get('/drawings?select=id,drawing_no,part_name,file_name,status,file_path&order=created_at'),
    get('/process_cards?select=id,card_no,status,drawing_id,created_by&order=created_at'),
    get('/drawing_fields?select=id,drawing_id'),
    get('/process_steps?select=id,card_id'),
  ]);

  const fieldCount = new Map();
  for (const f of fields) fieldCount.set(f.drawing_id, (fieldCount.get(f.drawing_id) ?? 0) + 1);
  const stepCount = new Map();
  for (const s of steps) stepCount.set(s.card_id, (stepCount.get(s.card_id) ?? 0) + 1);

  const dMap = new Map(drawings.map((d) => [d.id, d]));
  const rows = drawings.map((d) => ({
    drawingId: d.id,
    drawingNo: d.drawing_no,
    partName: d.part_name,
    fileName: d.file_name,
    status: d.status,
    category: classify(d.drawing_no, d.part_name),
    fieldCount: fieldCount.get(d.id) ?? 0,
    cards: cards
      .filter((c) => c.drawing_id === d.id)
      .map((c) => ({ cardId: c.id, cardNo: c.card_no, status: c.status, steps: stepCount.get(c.id) ?? 0, createdBy: c.created_by })),
  }));

  const orphanCards = cards.filter((c) => !dMap.has(c.drawing_id));

  const byCategory = {};
  for (const r of rows) {
    byCategory[r.category] = byCategory[r.category] ?? { drawings: 0, fields: 0, cards: 0, steps: 0 };
    byCategory[r.category].drawings += 1;
    byCategory[r.category].fields += r.fieldCount;
    byCategory[r.category].cards += r.cards.length;
    byCategory[r.category].steps += r.cards.reduce((a, c) => a + c.steps, 0);
  }

  return { label, projectRef: new URL(url).hostname.split('.')[0], rows, orphanCards, byCategory };
}

const dev = await inventory('开发库', '.env.development.local');
const prod = await inventory('生产库', '.env.local');

for (const inv of [dev, prod]) {
  console.log(`\n=== ${inv.label} ${inv.projectRef} ===`);
  for (const [cat, s] of Object.entries(inv.byCategory).sort((a, b) => b[1].drawings - a[1].drawings)) {
    console.log(`  ${cat.padEnd(18)} 图纸 ${String(s.drawings).padStart(3)}｜字段 ${String(s.fields).padStart(4)}｜卡 ${String(s.cards).padStart(3)}｜步骤 ${String(s.steps).padStart(4)}`);
  }
  if (inv.orphanCards.length) console.log(`  孤儿卡（图纸已不存在）：${inv.orphanCards.length} 张 → ${inv.orphanCards.map((c) => c.card_no).join(', ')}`);
  const nonTarget = inv.rows.filter((r) => r.category !== '法兰盘');
  console.log(`  非目标明细 ${nonTarget.length} 条：`);
  for (const r of nonTarget) console.log(`    ${String(r.drawingNo ?? '(空)').padEnd(18)} ${String(r.partName ?? '(空)').padEnd(20)} ${r.category}  卡 ${r.cards.length}`);
}

if (jsonOut) {
  fs.mkdirSync(path.dirname(jsonOut), { recursive: true });
  fs.writeFileSync(jsonOut, JSON.stringify({ dev, prod }, null, 2), 'utf8');
  console.log(`\n台账 JSON：${jsonOut}`);
}

if (wantSql) {
  const ids = (inv) => {
    const list = inv.rows.filter((r) => r.category !== '法兰盘').map((r) => r.drawingId);
    for (const c of inv.orphanCards) list.push(c.cardId);
    return list;
  };
  const cardIds = (inv) => {
    const badDrawings = new Set(inv.rows.filter((r) => r.category !== '法兰盘').map((r) => r.drawingId));
    return [...inv.rows.flatMap((r) => (badDrawings.has(r.drawingId) ? r.cards.map((c) => c.cardId) : [])), ...inv.orphanCards.map((c) => c.cardId)];
  };
  for (const [name, inv] of [['开发库', dev], ['生产库', prod]]) {
    const d = ids(inv);
    const c = cardIds(inv);
    console.log(`\n-- ${name} ${inv.projectRef}：删 ${d.length} 张非目标图纸、${c.length} 张卡（先备份再跑）`);
    console.log(`-- 备份：create table bak_drawings_20261203 as select * from drawings where id in (${d.map((x) => `'${x}'`).join(',') || 'null'});`);
    if (c.length) console.log(`delete from process_steps where card_id in (${c.map((x) => `'${x}'`).join(',')});`);
    if (c.length) console.log(`delete from process_cards where id in (${c.map((x) => `'${x}'`).join(',')});`);
    if (d.length) console.log(`delete from drawing_fields where drawing_id in (${d.map((x) => `'${x}'`).join(',')});`);
    if (d.length) console.log(`delete from drawings where id in (${d.map((x) => `'${x}'`).join(',')});`);
  }
}
