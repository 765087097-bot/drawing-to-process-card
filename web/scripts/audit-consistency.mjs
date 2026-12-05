#!/usr/bin/env node
/**
 * 一致性体检（只读）+ 台账自动段
 *
 * 查什么：
 *   1) 图纸没有字段（解析失败或空壳）
 *   2) 卡没有工序步骤（出卡了但没内容）
 *   3) 卡没有向量（进不了相似检索）
 *   4) 图号重复（同一零件多份图纸，演示会看到重影）
 *   5) 零件名为空、图号为空
 *   6) storage 里有没有对应原图
 *
 * 为什么要有 --write-doc：
 *   台账里的「两库现状 / 体检表」原来靠人手抄脚本输出，改过一轮数字就对不上了
 *   （卡号停在删卡前的旧编号）。数字由脚本直接写进标记块，人只写解释，避免再错。
 *
 * 用法：
 *   node scripts/audit-consistency.mjs --env=dev
 *   node scripts/audit-consistency.mjs --env=both --write-doc
 *   node scripts/audit-consistency.mjs --env=both --json=data/体检_两库.json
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

async function audit(name) {
  const conf = ENVS[name];
  if (!conf) throw new Error(`未知环境 ${name}，只支持 dev / prod / both`);
  const env = loadEnv([conf.file, '.env']);
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error(`${conf.label} 缺少 SUPABASE 配置（${conf.file}）`);
  const bucket = env.SUPABASE_BUCKET_DRAWINGS || 'drawings';
  const H = { apikey: key, Authorization: `Bearer ${key}`, 'User-Agent': 'curl/8.5.0' };
  const projectRef = new URL(url).hostname.split('.')[0];

  const get = async (p) => {
    const r = await fetch(`${url}/rest/v1${p}`, { headers: H });
    if (!r.ok) throw new Error(`GET ${p} ${r.status} ${(await r.text()).slice(0, 160)}`);
    return r.json();
  };

  // PostgREST 单次最多回 1000 行，字段与工序超过这个量必须翻页，否则会把第 1000 行之后的图纸误判成「无字段」
  const PAGE = 1000;
  const getAll = async (p) => {
    const out = [];
    for (let from = 0; ; from += PAGE) {
      const r = await fetch(`${url}/rest/v1${p}`, {
        headers: { ...H, Range: `${from}-${from + PAGE - 1}`, 'Range-Unit': 'items', 'Accept-Ranges': 'items' },
      });
      if (!r.ok && r.status !== 206) throw new Error(`GET ${p} ${r.status} ${(await r.text()).slice(0, 160)}`);
      const chunk = await r.json();
      out.push(...chunk);
      if (chunk.length < PAGE) break;
    }
    return out;
  };

  const [drawings, cards, fields, steps] = await Promise.all([
    getAll('/drawings?select=id,drawing_no,part_name,file_path,file_name,status,mime_type&order=created_at'),
    getAll('/process_cards?select=id,card_no,drawing_id,status,embedding&order=created_at'),
    getAll('/drawing_fields?select=id,drawing_id,field_key&order=id'),
    getAll('/process_steps?select=id,card_id&order=id'),
  ]);

  const fCount = new Map();
  for (const f of fields) fCount.set(f.drawing_id, (fCount.get(f.drawing_id) ?? 0) + 1);
  const sCount = new Map();
  for (const s of steps) sCount.set(s.card_id, (sCount.get(s.card_id) ?? 0) + 1);

  const noFields = drawings.filter((d) => !fCount.get(d.id));
  const noSteps = cards.filter((c) => !sCount.get(c.id));
  const noEmb = cards.filter((c) => !c.embedding);
  const dupNo = Object.entries(
    drawings.reduce((a, d) => {
      const k = d.drawing_no ?? '(空)';
      (a[k] = a[k] ?? []).push(d);
      return a;
    }, {}),
  ).filter(([, v]) => v.length > 1);
  const noPart = drawings.filter((d) => !d.part_name);

  // storage 对照
  const listDir = async (prefix) => {
    const r = await fetch(`${url}/storage/v1/object/list/${bucket}`, {
      method: 'POST',
      headers: { ...H, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix, limit: 1000, offset: 0, sortBy: { column: 'name', order: 'asc' } }),
    });
    if (!r.ok) throw new Error(`list ${prefix} ${r.status}`);
    return r.json();
  };
  const allObjects = async (prefix = '') => {
    const out = [];
    for (const e of await listDir(prefix)) {
      const full = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.id === null) out.push(...(await allObjects(full)));
      else out.push(full);
    }
    return out;
  };
  const objs = new Set(await allObjects(''));
  const noFile = drawings.filter((d) => !d.file_path || !objs.has(d.file_path));

  const result = {
    env: name,
    label: conf.label,
    projectRef,
    counts: { drawings: drawings.length, fields: fields.length, cards: cards.length, steps: steps.length },
    issues: {
      noFields: noFields.map((d) => d.drawing_no ?? d.id.slice(0, 8)),
      noSteps: noSteps.map((c) => c.card_no),
      noEmb: noEmb.map((c) => c.card_no),
      dupNo: dupNo.map(([k, v]) => `${k}×${v.length}`),
      noPart: noPart.map((d) => d.drawing_no ?? d.id.slice(0, 8)),
      noFile: noFile.map((d) => `${d.drawing_no ?? d.id.slice(0, 8)}(${d.file_path ?? 'null'})`),
    },
    pool: cards.length - noEmb.length,
    objects: objs.size,
  };

  console.log(`\n=== ${result.label} ${projectRef} ===`);
  console.log(
    `图纸 ${result.counts.drawings}｜字段 ${result.counts.fields}｜卡 ${result.counts.cards}｜步骤 ${result.counts.steps}`
  );
  console.log(`\n问题清单`);
  const line = (k, arr) => console.log(`  ${k}${' '.repeat(Math.max(1, 16 - k.length))}${arr.length}${arr.length ? '：' + arr.join(', ') : ''}`);
  line('图纸无字段', result.issues.noFields);
  line('卡无工序步骤', result.issues.noSteps);
  line('卡无向量', result.issues.noEmb);
  line('图号重复', result.issues.dupNo);
  line('零件名为空', result.issues.noPart);
  line('原图取不到', result.issues.noFile);
  console.log(`\n相似检索池：${result.pool} 张卡有向量（同族判定阈值 0.70）`);
  return result;
}

function shortList(arr, max = 6) {
  if (arr.length <= max) return arr.join(', ');
  return `${arr.slice(0, max).join(', ')} …共 ${arr.length} 条`;
}

function renderBlock(results) {
  const now = new Date();
  const ts = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(
    now.getHours()
  ).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const dev = results.find((r) => r.env === 'dev');
  const prod = results.find((r) => r.env === 'prod');
  const cell = (fn) => `${dev ? fn(dev) : '—'} | ${prod ? fn(prod) : '—'}`;

  const lines = [];
  lines.push('<!-- AUTO:ledger:start -->');
  lines.push(
    `> 本段由 \`node scripts/audit-consistency.mjs --env=${results.length > 1 ? 'both' : results[0].env} --write-doc\` 于 **${ts}** 生成，数字请勿手改；解释写在段外。`
  );
  lines.push('');
  lines.push('| 检查项 | 开发库 | 生产库 |');
  lines.push('|---|---|---|');
  lines.push(
    `| 库 / 图纸 / 字段 / 卡 / 步骤 | ${cell((r) => `${r.projectRef}｜${r.counts.drawings} / ${r.counts.fields} / ${r.counts.cards} / ${r.counts.steps}`)} |`
  );
  lines.push(`| 图纸无字段 | ${cell((r) => r.issues.noFields.length)} |`);
  lines.push(`| 卡无工序步骤 | ${cell((r) => r.issues.noSteps.length)} |`);
  lines.push(`| 卡无向量（进不了相似检索） | ${cell((r) => r.issues.noEmb.length)} |`);
  lines.push(`| 图号重复 | ${cell((r) => r.issues.dupNo.length)} |`);
  lines.push(`| 零件名为空 | ${cell((r) => r.issues.noPart.length)} |`);
  lines.push(`| 原图取不到（storage 无对象） | ${cell((r) => r.issues.noFile.length)} |`);
  lines.push(`| 相似检索池（有向量的卡） | ${cell((r) => `${r.pool} 张`)} |`);
  lines.push('');
  lines.push('明细（只有非 0 项才列）：');
  for (const r of results) {
    const items = [
      ['卡无工序步骤', r.issues.noSteps],
      ['卡无向量', r.issues.noEmb],
      ['图纸无字段', r.issues.noFields],
      ['图号重复', r.issues.dupNo],
      ['零件名为空', r.issues.noPart],
      ['原图取不到', r.issues.noFile],
    ].filter(([, arr]) => arr.length > 0);
    if (items.length === 0) {
      lines.push(`- ${r.label}：无异常项`);
    } else {
      lines.push(`- ${r.label}：${items.map(([k, arr]) => `${k} ${arr.length}（${shortList(arr)}）`).join('；')}`);
    }
  }
  lines.push('<!-- AUTO:ledger:end -->');
  return lines.join('\n');
}

const targets = envName === 'both' ? ['dev', 'prod'] : [envName];
const results = [];
for (const t of targets) results.push(await audit(t));

if (jsonPath) {
  const out = path.resolve(webRoot, jsonPath);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2), 'utf8');
  console.log(`\n体检 JSON：${out}`);
}

if (writeDoc) {
  const block = renderBlock(results);
  if (!fs.existsSync(docPath)) throw new Error(`台账不存在：${docPath}`);
  const doc = fs.readFileSync(docPath, 'utf8');
  const re = /<!-- AUTO:ledger:start -->[\s\S]*?<!-- AUTO:ledger:end -->/;
  if (!re.test(doc)) {
    throw new Error('台账里没有 AUTO:ledger 标记块；先在「两库现状」一节放一对 <!-- AUTO:ledger:start --> / <!-- AUTO:ledger:end --> 标记');
  }
  fs.writeFileSync(docPath, doc.replace(re, block), 'utf8');
  console.log(`\n已写入台账自动段：${docPath}`);
}
