#!/usr/bin/env node
/**
 * 修「历史导入」演示行的原图：DWG-001 的 file_path 是 seed/history/DWG-001.csv，
 * bucket 里根本没有这个对象 → 详情页 / 依据抽屉取原图 500。
 *
 * 做法：把本地合成法兰盘图（FLG-001）上传为 seed/history/DWG-001.png，
 * 并把 drawings 行的 file_path / file_name / mime_type 指过去。
 * 明确：这是演示样例图，字段与工序是人工种入的样例，不作为真值依据。
 *
 * 用法：node scripts/fix-seed-image.mjs --env=dev|prod
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const projRoot = path.resolve(webRoot, '..');
const IMG = path.join(projRoot, 'AI原生人才计划', '法兰盘合成数据集-v1', 'images', 'FLG-001_v1.png');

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
const envName = (args.find((a) => a.startsWith('--env=')) ?? '--env=dev').split('=')[1];
const conf = { dev: { label: '开发库', file: '.env.development.local' }, prod: { label: '生产库', file: '.env.local' } }[envName];
const env = loadEnv([conf.file, '.env']);
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
const bucket = env.SUPABASE_BUCKET_DRAWINGS || 'drawings';
const H = { apikey: key, Authorization: `Bearer ${key}`, 'User-Agent': 'curl/8.5.0' };
console.log(`\n=== ${conf.label} ${new URL(url).hostname.split('.')[0]} ===`);

const target = 'seed/history/DWG-001.png';
const buf = fs.readFileSync(IMG);
const up = await fetch(`${url}/storage/v1/object/${bucket}/${target}`, {
  method: 'POST',
  headers: { ...H, 'Content-Type': 'image/png', 'x-upsert': 'true' },
  body: buf,
});
console.log(`上传 ${target} (${buf.length}B) → ${up.status}`);
if (!up.ok) process.exit(1);

const patch = await fetch(`${url}/rest/v1/drawings?file_path=eq.seed%2Fhistory%2FDWG-001.csv`, {
  method: 'PATCH',
  headers: { ...H, 'Content-Type': 'application/json', Prefer: 'return=representation' },
  body: JSON.stringify({
    file_path: target,
    file_name: '演示样例_法兰盘_DWG-001.png',
    mime_type: 'image/png',
    size_bytes: buf.length,
  }),
});
const rows = patch.ok ? await patch.json() : [];
console.log(`更新 drawings 行 → ${patch.status}，影响 ${rows.length} 张：${rows.map((r) => r.drawing_no).join(', ')}`);
