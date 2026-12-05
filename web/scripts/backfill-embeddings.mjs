#!/usr/bin/env node
/**
 * 工序卡向量回填（命令行版）
 *
 * 为什么有它：线上那条 POST /api/admin/backfill-embeddings 需要登录会话，
 * 补历史卡时经常拿不到一个有效 cookie；这里直接用 service_role 走 REST，
 * 逻辑与 lib/process/card-embed.ts 完全一致（同一个摘要拼装 + 同一路 embedding），
 * 否则查询向量和库内向量不在同一语义空间，相似度会整体失真。
 *
 * 用法：
 *   node scripts/backfill-embeddings.mjs              # 默认打开发库（.env.development.local 优先）
 *   node scripts/backfill-embeddings.mjs --prod       # 显式打生产库（.env.local）
 *   node scripts/backfill-embeddings.mjs --dry-run    # 只算摘要和预计条数，不调 embedding、不写库
 *   node scripts/backfill-embeddings.mjs --force      # 已有向量也重算
 *   node scripts/backfill-embeddings.mjs --card <id>  # 只处理指定卡（可重复）
 *
 * 只给「已确认之后」的卡建向量：草稿还会改，提前入池会污染检索（与 card-embed.ts 同规则）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');

const args = process.argv.slice(2);
const isProd = args.includes('--prod');
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const onlyCards = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--card' && args[i + 1]) onlyCards.push(args[i + 1]);
}

/** 与 next dev 一致：.env.development.local > .env.local > .env；--prod 时用生产文件优先 */
function loadEnv(files) {
  const out = {};
  for (const f of files) {
    const p = path.join(webRoot, f);
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      if (/^\s*#/.test(line)) continue;
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return out;
}

const env = isProd
  ? loadEnv(['.env.local', '.env'])
  : loadEnv(['.env.development.local', '.env.local', '.env']);

const url = env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
const embedKey = env.EMBEDDING_API_KEY;
const embedBase = (env.EMBEDDING_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/+$/, '');
const embedModel = env.EMBEDDING_MODEL || 'text-embedding-v3';
const embedDim = Number(env.EMBEDDING_DIM || 1024);

if (!url || !serviceKey) {
  console.error('缺少 NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
  process.exit(1);
}
if (!dryRun && !embedKey) {
  console.error('缺少 EMBEDDING_API_KEY');
  process.exit(1);
}

const projectRef = new URL(url).hostname.split('.')[0];
console.log(`目标库：${projectRef}（${isProd ? '生产 .env.local' : '开发 .env.development.local'}）`);
console.log(`模型：${embedModel} / ${embedDim} 维${dryRun ? '（dry-run，不写库）' : ''}`);

const HEADERS = {
  apikey: serviceKey,
  Authorization: `Bearer ${serviceKey}`,
  'User-Agent': 'curl/8.5.0',
  'Content-Type': 'application/json',
};

const EMBEDDABLE = ['confirmed', 'pending_approve', 'approved', 'locked', 'exported'];

async function rest(pathname, init = {}) {
  const res = await fetch(`${url}/rest/v1${pathname}`, { ...init, headers: { ...HEADERS, ...(init.headers || {}) } });
  const text = await res.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

/** 与 lib/process/generate.ts 的 fmtTol / buildDrawingSummary 逐字对齐 */
function fmtTol(d) {
  const base = `${d.nominal}${d.unit ? ` ${d.unit}` : ''}`;
  if (d.tolUpper === null && d.tolLower === null) return base;
  const up = d.tolUpper === null ? '?' : d.tolUpper > 0 ? `+${d.tolUpper}` : String(d.tolUpper);
  const low = d.tolLower === null ? '?' : String(d.tolLower);
  return `${base}（${up}/${low}）`;
}

function buildSummary({ partName, material, fields, dimensions }) {
  const pick = (k) => fields.find((f) => f.key === k)?.value ?? '';
  const parts = [
    partName ?? '',
    material ?? '',
    pick('thread'),
    pick('heat_treatment'),
    pick('surface_treatment'),
    pick('surface_roughness'),
    dimensions.length > 0 ? `主要尺寸 ${dimensions.slice(0, 6).map(fmtTol).join('、')}` : '',
  ];
  return parts.filter(Boolean).join('；');
}

async function embed(text) {
  const res = await fetch(`${embedBase}/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${embedKey}` },
    body: JSON.stringify({ model: embedModel, input: [text], dimensions: embedDim, encoding_format: 'float' }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`HTTP ${res.status} ${body?.error?.code ?? ''} ${body?.error?.message ?? ''}`.slice(0, 200));
  const v = body.data?.[0]?.embedding ?? [];
  if (v.length !== embedDim) throw new Error(`维度 ${v.length} ≠ ${embedDim}`);
  return v;
}

async function buildCardSummary(card) {
  const d = await rest(`/drawings?select=id,drawing_no,part_name&id=eq.${card.drawing_id}`);
  const drawing = Array.isArray(d.body) ? d.body[0] : null;
  const f = await rest(
    `/drawing_fields?select=field_key,field_label,field_value,corrected_value,value_num,tol_upper,tol_lower,unit,review_status,seq&drawing_id=eq.${card.drawing_id}&order=seq`
  );
  const rows = Array.isArray(f.body) ? f.body : [];
  const fields = [];
  const dimensions = [];
  for (const r of rows) {
    if (r.review_status === 'rejected') continue;
    const value = (r.corrected_value ?? r.field_value ?? '').trim();
    if (r.field_key === 'dimension') {
      if (r.value_num === null) continue;
      dimensions.push({
        nominal: Number(r.value_num),
        tolUpper: r.tol_upper === null ? null : Number(r.tol_upper),
        tolLower: r.tol_lower === null ? null : Number(r.tol_lower),
        unit: r.unit,
        order: r.seq,
      });
    } else if (value) {
      fields.push({ key: r.field_key, label: r.field_label ?? r.field_key, value, unit: r.unit });
    }
  }
  const summary = buildSummary({
    partName: drawing?.part_name ?? fields.find((x) => x.key === 'part_name')?.value ?? null,
    material: fields.find((x) => x.key === 'material')?.value ?? null,
    fields,
    dimensions,
  });
  return { summary, drawingNo: drawing?.drawing_no ?? null, partName: drawing?.part_name ?? null };
}

const sel = onlyCards.length > 0 ? `&id=in.(${onlyCards.join(',')})` : '';
const cards = await rest(`/process_cards?select=id,card_no,status,drawing_id,embedding&order=created_at${sel}`);
if (!Array.isArray(cards.body)) {
  console.error('读取工序卡失败：', cards.status, cards.body);
  process.exit(1);
}

let embedded = 0;
let skipped = 0;
let failed = 0;

for (const card of cards.body) {
  const tag = `${card.card_no}［${card.status}］`;
  if (!EMBEDDABLE.includes(card.status)) {
    console.log(`跳过 ${tag}：状态不入池`);
    skipped++;
    continue;
  }
  if (card.embedding && !force) {
    console.log(`跳过 ${tag}：已有向量`);
    skipped++;
    continue;
  }
  let built;
  try {
    built = await buildCardSummary(card);
  } catch (e) {
    console.log(`失败 ${tag}：读图纸/字段出错 ${e.message}`);
    failed++;
    continue;
  }
  if (!built.summary.trim()) {
    console.log(`跳过 ${tag}：摘要为空`);
    skipped++;
    continue;
  }
  if (dryRun) {
    console.log(`[dry] ${tag} 摘要=「${built.summary.slice(0, 90)}」`);
    continue;
  }
  try {
    const vec = await embed(built.summary);
    const up = await rest(`/process_cards?id=eq.${card.id}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ embedding: vec }),
    });
    if (up.status >= 300) throw new Error(`写回 HTTP ${up.status} ${JSON.stringify(up.body).slice(0, 120)}`);
    console.log(`写入 ${tag} dim=${vec.length} 摘要=「${built.summary.slice(0, 70)}」`);
    embedded++;
  } catch (e) {
    console.log(`失败 ${tag}：${e.message}`);
    failed++;
  }
}

console.log(`\n完成：写入 ${embedded} / 跳过 ${skipped} / 失败 ${failed}（共 ${cards.body.length} 张卡）`);
if (failed > 0) process.exit(2);
