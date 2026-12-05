#!/usr/bin/env node
/**
 * 演示件种入（生产库）：从法兰盘合成集真值表取 PDF/PNG 图 + 字段，建成「已核对」图纸，
 * 让生产库有可走通"生成草稿 → 核对 → 签审 → 导出"的真实样本。
 *
 * 为什么不用手写步骤：步骤必须由系统自己的 /api/drawings/[id]/generate 真跑 DeepSeek 生成，
 * 这样演示里看到的草稿就是产品的真实输出；本脚本只负责把图纸与字段按真值落库。
 *
 * 用法：
 *   node scripts/seed-demo-drawings.mjs --env=prod --drawings=FLG-031,FLG-032,FLG-033 --dry-run
 *   node scripts/seed-demo-drawings.mjs --env=prod --drawings=FLG-031,FLG-032,FLG-033
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const projRoot = path.resolve(webRoot, '..');
const DS = path.join(projRoot, 'AI原生人才计划', '法兰盘合成数据集-v1');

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

/** 极简 CSV 解析（带引号字段） */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (c === '\r') {
      /* skip */
    } else cell += c;
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const [head, ...body] = rows;
  return body
    .filter((r) => r.length === head.length && r.some((x) => x !== ''))
    .map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i]])));
}

const args = process.argv.slice(2);
const envName = (args.find((a) => a.startsWith('--env=')) ?? '--env=prod').split('=')[1];
const listArg = (args.find((a) => a.startsWith('--drawings=')) ?? '').split('=')[1];
const want = (listArg || 'FLG-031,FLG-032,FLG-033').split(',').map((s) => s.trim()).filter(Boolean);
const dry = args.includes('--dry-run');

const conf = { dev: { label: '开发库', file: '.env.development.local' }, prod: { label: '生产库', file: '.env.local' } }[envName];
const env = loadEnv([conf.file, '.env']);
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
const bucket = env.SUPABASE_BUCKET_DRAWINGS || 'drawings';
const H = { apikey: key, Authorization: `Bearer ${key}`, 'User-Agent': 'curl/8.5.0', 'Content-Type': 'application/json' };

const truth = parseCsv(fs.readFileSync(path.join(DS, '真值_法兰盘100张.csv'), 'utf8'));
const manifest = parseCsv(fs.readFileSync(path.join(DS, '图纸清单_法兰盘100张.csv'), 'utf8'));
const manByNo = new Map(manifest.map((m) => [m['图号'], m]));

console.log(`\n=== ${conf.label} ${new URL(url).hostname.split('.')[0]} ===`);

for (const no of want) {
  const rows = truth.filter((r) => r.drawing_no === no && r.truth_status === 'present');
  if (!rows.length) {
    console.log(`✗ ${no}：真值表里没有 present 行，跳过`);
    continue;
  }
  const man = manByNo.get(no) ?? {};
  const local = fs
    .readdirSync(path.join(DS, 'images'))
    .find((f) => new RegExp(`^${no}_[^/]*\\.(png|jpg|jpeg)$`, 'i').test(f));
  if (!local) {
    console.log(`✗ ${no}：images 目录里找不到图，跳过`);
    continue;
  }
  const filePath = `demo/${no}.png`;
  const buf = fs.readFileSync(path.join(DS, 'images', local));
  const isJpg = /\.(jpg|jpeg)$/i.test(local);
  const target = isJpg ? `demo/${no}.jpg` : filePath;

  const partName = rows.find((r) => r.field_key === 'part_name')?.truth_value ?? '法兰盘';
  console.log(`\n— ${no}｜${partName}｜${man['材料牌号'] ?? ''}｜源图 ${local}（${(buf.length / 1024).toFixed(0)} KB）`);

  if (dry) {
    console.log(`  [dry] 将上传 ${target}、插入图纸 + ${rows.length} 个字段`);
    continue;
  }

  // 已存在就跳过（幂等）
  const exist = await fetch(`${url}/rest/v1/drawings?drawing_no=eq.${encodeURIComponent(no)}&select=id,status`, { headers: H });
  const existing = await exist.json();
  if (existing.length) {
    console.log(`  = 已存在（${existing[0].status}），跳过：${existing[0].id}`);
    continue;
  }

  const up = await fetch(`${url}/storage/v1/object/${bucket}/${target}`, {
    method: 'POST',
    headers: { ...H, 'Content-Type': isJpg ? 'image/jpeg' : 'image/png', 'x-upsert': 'true' },
    body: buf,
  });
  if (!up.ok) {
    console.log(`  ✗ 上传失败 ${up.status} ${(await up.text()).slice(0, 120)}`);
    continue;
  }

  const ins = await fetch(`${url}/rest/v1/drawings`, {
    method: 'POST',
    headers: { ...H, Prefer: 'return=representation' },
    body: JSON.stringify({
      drawing_no: no,
      part_name: partName,
      drawing_version: rows.find((r) => r.field_key === 'drawing_version')?.truth_value ?? 'v1',
      customer_code: man['客户编号'] ?? null,
      file_name: `${no}_演示图.png`,
      file_path: target,
      mime_type: isJpg ? 'image/jpeg' : 'image/png',
      size_bytes: buf.length,
      page_count: 1,
      file_sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      status: 'reviewed',
      ocr_engine: 'truth-import',
      uploaded_by: 'demo-seed',
    }),
  });
  if (!ins.ok) {
    console.log(`  ✗ 插图纸失败 ${ins.status} ${(await ins.text()).slice(0, 200)}`);
    continue;
  }
  const [drawing] = await ins.json();

  const fields = rows.map((r, i) => ({
    drawing_id: drawing.id,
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
    reviewed_by: 'demo-seed',
    reviewed_at: new Date().toISOString(),
  }));
  const fIns = await fetch(`${url}/rest/v1/drawing_fields`, {
    method: 'POST',
    headers: { ...H, Prefer: 'return=minimal' },
    body: JSON.stringify(fields),
  });
  console.log(`  图纸 ${drawing.id}｜字段 ${fields.length} 条 → HTTP ${fIns.status}${fIns.ok ? '' : ' ' + (await fIns.text()).slice(0, 200)}`);
}
