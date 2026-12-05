#!/usr/bin/env node
/**
 * 真人签审批次（生产库）：把 D1 里尚未入库的 30 张灌进生产库，只做「图纸 + 字段 + AI 生成」，
 * 工序确认、SKIP 理由、三级签审全部留给真人，所以这批卡的签审记录里不会有脚本留下的痕迹。
 *
 * 与 seed-prod-baseline.mjs 的区别：
 *   - 数据源换成 D1 合成集（前 30 张），customer_code=真人签审批次
 *   - 生成身份用 AI-gen-engineer，避免任何人把 created_by 误读成真人工艺员
 *   - 默认不补工时、不确认工序、不写 SKIP 理由、不签审（--with-signoff 才走演示签审，仅调试用）
 *
 * 用法：
 *   node scripts/seed-human-batch.mjs --dry-run
 *   node scripts/seed-human-batch.mjs --limit=30
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const projRoot = path.resolve(webRoot, '..');
const DS = path.join(projRoot, 'AI原生人才计划', '法兰盘合成数据集-v1');

const args = process.argv.slice(2);
const argOf = (n, d = '') => (args.find((a) => a.startsWith(`--${n}=`)) ?? `--${n}=${d}`).split('=').slice(1).join('=');
const envName = argOf('env', 'prod');
const base = argOf('base', 'http://127.0.0.1:3313');
const limit = Number(argOf('limit', '30'));
const startAt = Number(argOf('from', '1'));
const dry = args.includes('--dry-run');
const withSignoff = args.includes('--with-signoff');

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

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  return body
    .filter((r) => r.length === head.length && r.some((x) => x !== ''))
    .map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i]])));
}

const env = loadEnv([envName === 'dev' ? '.env.development.local' : '.env.local', '.env']);
const SB = env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
const bucket = env.SUPABASE_BUCKET_DRAWINGS || 'drawings';
const RH = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'User-Agent': 'curl/8.5.0', 'Content-Type': 'application/json' };
const AH = (user, role) => ({ ...RH, 'x-demo-user': user, 'x-demo-role': role });

const truth = parseCsv(fs.readFileSync(path.join(DS, '真值_法兰盘100张.csv'), 'utf8'));
const images = fs.readdirSync(path.join(DS, 'images'));
const allNos = [...new Set(truth.map((r) => r.drawing_no))].sort();
const nos = allNos.slice(startAt - 1, startAt - 1 + limit);

const get = async (p) => (await fetch(`${SB}/rest/v1${p}`, { headers: RH })).json();
const jpost = async (url, body, headers = RH) => {
  const h = { ...headers };
  if (url.includes('/rest/v1/') && body !== undefined) h.Prefer = 'return=representation';
  const r = await fetch(url, { method: 'POST', headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const txt = await r.text();
  let json = null;
  try { json = txt ? JSON.parse(txt) : null; } catch { /* 非 JSON */ }
  return { status: r.status, ok: r.ok, text: txt.slice(0, 300), json };
};

const buildFields = (drawingId, rows) =>
  rows.map((r, i) => ({
    drawing_id: drawingId,
    seq: i + 1,
    field_key: r.field_key,
    field_label: r.field_label || r.field_key,
    field_value: r.truth_value || null,
    raw_text: r.truth_value || null,
    value_type: r.field_key === 'dimension' ? 'dimension' : r.truth_num ? 'number' : 'text',
    value_num: r.truth_num ? Number(r.truth_num) : null,
    tol_upper: r.truth_tol_upper ? Number(r.truth_tol_upper) : null,
    tol_lower: r.truth_tol_lower ? Number(r.truth_tol_lower) : null,
    unit: r.truth_unit || null,
    is_key_field: ['material', 'heat_treatment', 'surface_treatment', 'surface_roughness', 'thread'].includes(r.field_key),
    confidence: null,
    review_status: 'confirmed',
    reviewed_by: 'truth-import',
    reviewed_at: new Date().toISOString(),
  }));

console.log(`\n=== 真人签审批次：${nos.length} 张（D1 合成集 FLG-${String(startAt).padStart(3, '0')} 起）｜${new URL(SB).hostname.split('.')[0]} ===`);
console.log(`生成入口 ${base}${dry ? '｜DRY RUN' : ''}｜签审：${withSignoff ? '演示身份（仅调试）' : '留给真人'}`);

const summary = { seeded: 0, reused: 0, generated: 0, genFail: 0, cards: [] };

for (const [idx, no] of nos.entries()) {
  const rows = truth.filter((r) => r.drawing_no === no && r.truth_status === 'present');
  const local = images.find((f) => new RegExp(`^${no}_[^/]*\\.(png|jpg|jpeg)$`, 'i').test(f));
  const tag = `[${idx + 1}/${nos.length}] ${no}`;
  if (!rows.length || !local) {
    console.log(`${tag} 跳过：真值 ${rows.length} 行 / 图 ${local ?? '缺失'}`);
    continue;
  }

  let drawingId;
  const existing = await get(`/drawings?drawing_no=eq.${encodeURIComponent(no)}&select=id,status`);
  if (existing.length) {
    drawingId = existing[0].id;
    console.log(`${tag} 图纸已存在（${existing[0].status}），复用 ${drawingId}`);
    summary.reused += 1;
  } else if (dry) {
    console.log(`${tag} [dry] 将建图纸 + ${rows.length} 字段 + 生成`);
    continue;
  } else {
    const buf = fs.readFileSync(path.join(DS, 'images', local));
    const isJpg = /\.(jpg|jpeg)$/i.test(local);
    const target = `human/${no}.${isJpg ? 'jpg' : 'png'}`;
    const up = await fetch(`${SB}/storage/v1/object/${bucket}/${target}`, {
      method: 'POST',
      headers: { ...RH, 'Content-Type': isJpg ? 'image/jpeg' : 'image/png', 'x-upsert': 'true' },
      body: buf,
    });
    if (!up.ok) {
      console.log(`${tag} ✗ 上传失败 ${up.status} ${(await up.text()).slice(0, 120)}`);
      continue;
    }
    const ins = await jpost(`${SB}/rest/v1/drawings`, {
      drawing_no: no,
      part_name: rows.find((r) => r.field_key === 'part_name')?.truth_value ?? '法兰盘',
      drawing_version: rows.find((r) => r.field_key === 'drawing_version')?.truth_value ?? 'v1',
      customer_code: '真人签审批次',
      file_name: local,
      file_path: target,
      mime_type: isJpg ? 'image/jpeg' : 'image/png',
      size_bytes: buf.length,
      page_count: 1,
      file_sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      status: 'reviewed',
      ocr_engine: 'truth-import',
      uploaded_by: 'truth-import',
    });
    if (!ins.ok) {
      console.log(`${tag} ✗ 建图纸失败 ${ins.status} ${ins.text}`);
      continue;
    }
    drawingId = ins.json?.[0]?.id;
    if (!drawingId) {
      console.log(`${tag} ✗ 建图纸返回无 id：${ins.status} ${ins.text}`);
      continue;
    }
    const fields = buildFields(drawingId, rows);
    const fIns = await jpost(`${SB}/rest/v1/drawing_fields`, fields);
    if (!fIns.ok) {
      console.log(`${tag} ✗ 灌字段失败 ${fIns.status} ${fIns.text}`);
      continue;
    }
    console.log(`${tag} 建图纸 ${drawingId}｜字段 ${fields.length}`);
    summary.seeded += 1;
  }

  const cards0 = await get(`/process_cards?drawing_id=eq.${drawingId}&select=id,card_no,status`);
  const live = cards0.find((c) => !['generating', 'generated', 'rejected', 'error'].includes(c.status));
  if (live) {
    console.log(`${tag} 已有生效卡 ${live.card_no}（${live.status}），跳过生成`);
    summary.cards.push({ no, drawingId, cardId: live.id, cardNo: live.card_no, status: live.status });
    continue;
  }
  if (dry) {
    console.log(`${tag} [dry] 将调用 /generate`);
    continue;
  }

  const t0 = Date.now();
  const gen = await jpost(`${base}/api/drawings/${drawingId}/generate`, undefined, AH('AI-gen-engineer', 'engineer'));
  const wall = ((Date.now() - t0) / 1000).toFixed(1);
  if (!gen.ok || !gen.json?.ok) {
    console.log(`${tag} ✗ 生成失败 HTTP ${gen.status}｜${wall}s｜${gen.json?.message ?? gen.text}`);
    summary.genFail += 1;
    continue;
  }
  const cardId = gen.json.cardId;
  const rules = gen.json.rules ?? {};
  const steps = await get(`/process_steps?card_id=eq.${cardId}&select=id,seq,step_name,unit_time_min,step_status&order=seq`);
  const report = await jpost(`${base}/api/cards/${cardId}/validate`, undefined, { 'Content-Type': 'application/json' });
  const skips = (report.json?.items ?? []).filter((i) => i.status === 'SKIP').map((i) => `${i.ruleCode}`);
  console.log(
    `${tag} 生成 OK ${wall}s｜卡 ${gen.json.cardNo}｜${steps.length} 工序｜缺工时 ${steps.filter((s) => s.unit_time_min === null).length}｜draft ${steps.filter((s) => s.step_status === 'draft').length}｜规则 B${rules.blocked} W${rules.warned} S${rules.skipped}｜SKIP ${skips.join(',') || '无'}`
  );
  summary.generated += 1;
  summary.cards.push({
    no,
    drawingId,
    cardId,
    cardNo: gen.json.cardNo,
    status: 'generated',
    steps: steps.length,
    missingTime: steps.filter((s) => s.unit_time_min === null).length,
    draftSteps: steps.filter((s) => s.step_status === 'draft').length,
    skips,
    genWallSec: Number(wall),
  });
}

const outDir = path.join(webRoot, 'data');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `真人批次_${envName}.json`);
if (!dry) fs.writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), base, summary }, null, 2), 'utf8');

console.log(`\n汇总：新建图纸 ${summary.seeded}｜复用 ${summary.reused}｜生成成功 ${summary.generated}｜生成失败 ${summary.genFail}`);
if (!dry) console.log(`批次清单：${out}`);
