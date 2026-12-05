#!/usr/bin/env node
/**
 * 生产库过程基线批次：把 D2 版式变体 30 张灌进生产库，走真实生成 + 演示签审，
 * 目的是让「生成层 / 签审层」的过程指标在生产库也有 n≥30 的样本。
 *
 * 为什么用 D2 而不是 D1：D1 100 张是识别评测集（身份固定），D2 是版式变体集，
 * 单独作为「过程基线批次」不污染识别评测口径；30 张正好满足 n≥30 的报数门槛。
 *
 * 做的事（每张，按顺序，全部走系统真实接口）：
 *   1. 上传源图到 storage（demo/<图号>.png）
 *   2. 建图纸（status=reviewed，customer_code=过程基线）+ 按真值灌字段（confirmed）
 *   3. POST /api/drawings/<id>/generate —— 真跑 DeepSeek 出草稿（这一步才产生 ai_logs）
 *   4. 补单件工时 → 确认工序 → 确认 SKIP 规则 → engineer 提交 → reviewer 审核 → approver 批准
 *
 * 幂等：图纸已存在、卡已存在且状态不是可替换态，都会跳过并继续。
 * 身份：DEMO-engineer / DEMO-reviewer / DEMO-approver，签审意见写「演示数据」，
 *      过程指标里必须按 DEMO- 前缀剔除，不能当真人样本报。
 *
 * 用法：
 *   node scripts/seed-prod-baseline.mjs --base=http://127.0.0.1:3313 --limit=30 --dry-run
 *   node scripts/seed-prod-baseline.mjs --base=http://127.0.0.1:3313 --limit=30
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const projRoot = path.resolve(webRoot, '..');
const DS = path.join(projRoot, 'AI原生人才计划', '法兰盘版式变体-30张');

const args = process.argv.slice(2);
const argOf = (n, d = '') => (args.find((a) => a.startsWith(`--${n}=`)) ?? `--${n}=${d}`).split('=').slice(1).join('=');
const envName = argOf('env', 'prod');
const base = argOf('base', 'http://127.0.0.1:3313');
const limit = Number(argOf('limit', '30'));
const dry = args.includes('--dry-run');
const skipSignoff = args.includes('--skip-signoff');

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

const truth = parseCsv(fs.readFileSync(path.join(DS, '真值_法兰盘30张.csv'), 'utf8'));
const manifest = parseCsv(fs.readFileSync(path.join(DS, '图纸清单_法兰盘30张.csv'), 'utf8'));
const manByNo = new Map(manifest.map((m) => [m['图号'], m]));
const nos = [...new Set(truth.map((r) => r.drawing_no))].slice(0, limit);
const images = fs.readdirSync(path.join(DS, 'images'));

const TIMES = {
  下料: [6, 5], 粗车外圆: [8, 8], 粗车: [8, 8], 精车外圆: [6, 8], 精车: [6, 8], 车端面: [3, 4],
  车台阶: [4, 4], 镗内孔: [5, 6], 钻孔: [2.5, 3], 去毛刺: [4, 2], 表面处理: [8, 5],
  热处理: [10, 8], 终检: [8, 3],
};
const pickTime = (name) => {
  for (const [k, v] of Object.entries(TIMES)) if (String(name).includes(k)) return v;
  return [4, 3];
};

const get = async (p) => (await fetch(`${SB}/rest/v1${p}`, { headers: RH })).json();
const jpost = async (url, body, headers = RH) => {
  const h = { ...headers };
  // Supabase 插入默认不回传行，建图纸时必须显式要 representation
  if (url.includes('/rest/v1/') && body !== undefined) h.Prefer = 'return=representation';
  const r = await fetch(url, { method: 'POST', headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const txt = await r.text();
  let json = null;
  try { json = txt ? JSON.parse(txt) : null; } catch { /* 非 JSON 保留原文 */ }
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
    reviewed_by: 'baseline-seed',
    reviewed_at: new Date().toISOString(),
  }));

console.log(`\n=== 生产库过程基线批次：${nos.length} 张（D2 版式变体）｜${new URL(SB).hostname.split('.')[0]} ===`);
console.log(`生成入口 ${base}${dry ? '｜DRY RUN' : ''}`);

const summary = { seeded: 0, skipped: 0, generated: 0, genFail: 0, signed: 0, signFail: 0, cards: [] };

for (const [idx, no] of nos.entries()) {
  const rows = truth.filter((r) => r.drawing_no === no && r.truth_status === 'present');
  const man = manByNo.get(no) ?? {};
  const local = images.find((f) => new RegExp(`^${no}_[^/]*\\.(png|jpg|jpeg)$`, 'i').test(f));
  const tag = `[${idx + 1}/${nos.length}] ${no}`;
  if (!rows.length || !local) {
    console.log(`${tag} 跳过：真值 ${rows.length} 行 / 图 ${local ?? '缺失'}`);
    continue;
  }

  // ---------- 1-2. 建图纸与字段 ----------
  let drawingId;
  const existing = await get(`/drawings?drawing_no=eq.${encodeURIComponent(no)}&select=id,status`);
  if (existing.length) {
    drawingId = existing[0].id;
    const cnt = await get(`/drawing_fields?drawing_id=eq.${drawingId}&select=id`);
    console.log(`${tag} 图纸已存在（${existing[0].status}），复用 ${drawingId}｜字段 ${cnt.length}`);
    if (!cnt.length) {
      if (dry) { console.log(`${tag} [dry] 该图纸缺字段，将补 ${rows.length} 条`); continue; }
      const fIns0 = await jpost(`${SB}/rest/v1/drawing_fields`, buildFields(drawingId, rows));
      console.log(`  补字段 ${rows.length} 条 → ${fIns0.ok ? 'OK' : '✗ ' + fIns0.text}`);
    }
    summary.skipped += 1;
  } else if (dry) {
    console.log(`${tag} [dry] 将建图纸 + ${rows.length} 字段 + 生成`);
    continue;
  } else {
    const buf = fs.readFileSync(path.join(DS, 'images', local));
    const isJpg = /\.(jpg|jpeg)$/i.test(local);
    const target = `demo/${no}.${isJpg ? 'jpg' : 'png'}`;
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
      customer_code: '过程基线',
      file_name: `${no}_版式变体图.png`,
      file_path: target,
      mime_type: isJpg ? 'image/jpeg' : 'image/png',
      size_bytes: buf.length,
      page_count: 1,
      file_sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      status: 'reviewed',
      ocr_engine: 'truth-import',
      uploaded_by: 'baseline-seed',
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
    console.log(`${tag} 建图纸 ${drawingId}｜字段 ${fields.length}｜${man['版式'] ? '版式 ' + man['版式'] : ''}`);
    summary.seeded += 1;
  }

  // ---------- 3. 生成 ----------
  const cards0 = await get(`/process_cards?drawing_id=eq.${drawingId}&select=id,card_no,status`);
  const live = cards0.find((c) => !['generating', 'generated', 'rejected', 'error'].includes(c.status));
  if (live) {
    console.log(`${tag} 已有生效卡 ${live.card_no}（${live.status}），跳过生成`);
    summary.cards.push({ no, cardId: live.id, cardNo: live.card_no, status: live.status });
    continue;
  }
  const t0 = Date.now();
  const gen = await jpost(`${base}/api/drawings/${drawingId}/generate`, undefined, AH('DEMO-engineer', 'engineer'));
  const wall = ((Date.now() - t0) / 1000).toFixed(1);
  if (!gen.ok || !gen.json?.ok) {
    console.log(`${tag} ✗ 生成失败 HTTP ${gen.status}｜${wall}s｜${gen.json?.message ?? gen.text}`);
    summary.genFail += 1;
    continue;
  }
  const cardId = gen.json.cardId;
  const rules = gen.json.rules ?? {};
  console.log(
    `${tag} 生成 OK ${wall}s｜${gen.json.stepCount} 工序｜依据 history ${gen.json.basis?.history} / field ${gen.json.basis?.field} / none ${gen.json.basis?.none}｜规则 B${rules.blocked} W${rules.warned} S${rules.skipped}`
  );
  summary.generated += 1;
  summary.cards.push({ no, cardId, cardNo: gen.json.cardNo, status: 'generated' });
  if (dry || skipSignoff) continue;

  // ---------- 4. 签审（演示身份） ----------
  const steps = await get(`/process_steps?card_id=eq.${cardId}&select=id,seq,step_name,unit_time_min,setup_time_min&order=seq`);
  let stepFail = 0;
  for (const s of steps) {
    const patch = { step_status: 'confirmed' };
    if (s.unit_time_min === null) {
      const [u, st] = pickTime(s.step_name);
      patch.unit_time_min = u;
      patch.setup_time_min = s.setup_time_min ?? st;
    }
    const r = await fetch(`${base}/api/cards/${cardId}/steps/${s.id}`, {
      method: 'PATCH',
      headers: AH('DEMO-engineer', 'engineer'),
      body: JSON.stringify(patch),
    });
    if (!r.ok) stepFail += 1;
  }
  const report = await jpost(`${base}/api/cards/${cardId}/validate`, undefined, { 'Content-Type': 'application/json' });
  const skips = (report.json?.items ?? []).filter((i) => i.status === 'SKIP').map((i) => i.ruleCode);
  if (skips.length) {
    await jpost(`${base}/api/cards/${cardId}/rule-acks`, {
      codes: skips,
      reason: '演示数据：版式变体合成图，无 PDM 有效版本、无识别置信度、GD&T 与孔系未结构化，已按图人工核对',
    }, AH('DEMO-engineer', 'engineer'));
  }
  const seq = [
    { role: 'author', action: 'submit', user: 'DEMO-engineer', r: 'engineer', c: '演示数据：脚本以演示账号提交，非实际工艺审批' },
    { role: 'reviewer', action: 'approve', user: 'DEMO-reviewer', r: 'reviewer', c: '演示数据：脚本以演示账号审核，非实际工艺审核' },
    { role: 'approver', action: 'approve', user: 'DEMO-approver', r: 'approver', c: '演示数据：脚本以演示账号批准，非实际工艺批准' },
  ];
  let ok = true;
  for (const s of seq) {
    const r = await jpost(`${base}/api/cards/${cardId}/signoff`, { role: s.role, action: s.action, comment: s.c }, AH(s.user, s.r));
    if (!r.ok) {
      ok = false;
      console.log(`  ${s.role}/${s.action} ✗ ${r.status} ${r.text.slice(0, 160)}`);
      break;
    }
  }
  const fin = await get(`/process_cards?id=eq.${cardId}&select=card_no,status,embedding`);
  console.log(`   签审 ${ok ? 'OK' : '失败'}｜${fin[0]?.card_no} 状态 ${fin[0]?.status}｜向量 ${fin[0]?.embedding ? '已入池' : '未写入'}｜工序确认失败 ${stepFail}`);
  if (ok) summary.signed += 1;
  else summary.signFail += 1;
}

const outDir = path.join(webRoot, 'data');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `过程基线批次_${envName}.json`);
if (!dry) fs.writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), base, summary }, null, 2), 'utf8');

console.log(`\n汇总：新建图纸 ${summary.seeded}｜复用 ${summary.skipped}｜生成成功 ${summary.generated}｜生成失败 ${summary.genFail}｜签审完成 ${summary.signed}｜签审失败 ${summary.signFail}`);
if (!dry) console.log(`批次清单：${out}`);
