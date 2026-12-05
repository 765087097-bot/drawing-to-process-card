#!/usr/bin/env node
/**
 * 校准卡图纸文件补齐：把本地法兰盘合成图像的实体文件上传到 storage，
 * 让 drawings.file_path（calibration/FLG-0xx.png）真的能取到图。
 *
 * 背景：30 张校准卡的 drawings 行写的是 calibration/FLG-001.png … FLG-030.png，
 * 但 bucket 里没有这些对象，详情页「看原图」必 404。本地实体图是 FLG-001_v1.png 这种带版本号的命名。
 *
 * 用法：
 *   node scripts/fix-calibration-storage.mjs --env=dev --dry-run
 *   node scripts/fix-calibration-storage.mjs --env=dev
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const projRoot = path.resolve(webRoot, '..');
const IMG_DIR = path.join(projRoot, 'AI原生人才计划', '法兰盘合成数据集-v1', 'images');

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
const dry = args.includes('--dry-run');
const conf = { dev: { label: '开发库', file: '.env.development.local' }, prod: { label: '生产库', file: '.env.local' } }[envName];

const env = loadEnv([conf.file, '.env']);
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
const bucket = env.SUPABASE_BUCKET_DRAWINGS || 'drawings';
const H = { apikey: key, Authorization: `Bearer ${key}`, 'User-Agent': 'curl/8.5.0' };
const projectRef = new URL(url).hostname.split('.')[0];

const r = await fetch(`${url}/rest/v1/drawings?select=drawing_no,file_path&file_path=like.calibration/*`, { headers: H });
if (!r.ok) throw new Error(`GET drawings ${r.status}`);
const need = await r.json();
console.log(`\n=== ${conf.label} ${projectRef} ===\n需补文件 ${need.length} 个`);

// 本地文件索引：FLG-001 -> FLG-001_v1.png（手机拍照那批是 .jpg）
const localIndex = new Map();
for (const f of fs.readdirSync(IMG_DIR)) {
  const m = f.match(/^(FLG-\d{3})_[^/]*\.(png|jpg|jpeg)$/i);
  if (m && !localIndex.has(m[1])) localIndex.set(m[1], path.join(IMG_DIR, f));
}

let ok = 0;
const miss = [];
for (const d of need) {
  const base = path.basename(d.file_path).replace(/\.(png|jpg|jpeg)$/i, '');
  const local = localIndex.get(base);
  if (!local) {
    miss.push(d.file_path);
    continue;
  }
  const buf = fs.readFileSync(local);
  const ext = path.extname(local).toLowerCase();
  const isJpg = ext === '.jpg' || ext === '.jpeg';
  const target = isJpg ? `calibration/${base}.jpg` : d.file_path; // 真身是 jpg 就把路径改成 jpg，别挂着 .png 的名字
  if (dry) {
    console.log(`  [dry] ${target} ⇐ ${path.basename(local)} (${buf.length}B)${target !== d.file_path ? `  ↺ 改路径 ${d.file_path} → ${target}` : ''}`);
    ok += 1;
    continue;
  }
  const up = await fetch(`${url}/storage/v1/object/${bucket}/${encodeURI(target)}`, {
    method: 'POST',
    headers: { ...H, 'Content-Type': isJpg ? 'image/jpeg' : 'image/png', 'x-upsert': 'true', 'Cache-Control': '3600' },
    body: buf,
  });
  if (!up.ok) {
    console.log(`  ✗ ${target} → ${up.status} ${(await up.text()).slice(0, 120)}`);
    continue;
  }
  if (target !== d.file_path) {
    const patch = await fetch(`${url}/rest/v1/drawings?file_path=eq.${encodeURIComponent(d.file_path)}`, {
      method: 'PATCH',
      headers: { ...H, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ file_path: target, mime_type: 'image/jpeg' }),
    });
    if (!patch.ok) console.log(`  ! 路径未更新 ${d.file_path} → ${patch.status}`);
  }
  ok += 1;
}
console.log(`上传成功 ${ok} / 需补 ${need.length}`);
if (miss.length) console.log(`本地无对应图 ${miss.length}：${miss.join(', ')}`);
