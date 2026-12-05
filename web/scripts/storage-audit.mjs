#!/usr/bin/env node
/**
 * 两库 storage 与向量的「孤儿」体检 + 清理
 *
 * 为什么：库内清理只删了数据库行，storage 里的图片对象和 card_embeddings 里的向量不会跟着走，
 * 留着会导致 bucket 里挂着一堆没有卡片/图纸指认的图片。
 *
 * 用法：
 *   node scripts/storage-audit.mjs --env=dev            # 只体检
 *   node scripts/storage-audit.mjs --env=dev --delete   # 删孤儿对象（先写备份清单）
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

const args = process.argv.slice(2);
const envName = (args.find((a) => a.startsWith('--env=')) ?? '--env=dev').split('=')[1];
const doDelete = args.includes('--delete');
const conf = { dev: { label: '开发库', file: '.env.development.local' }, prod: { label: '生产库', file: '.env.local' } }[envName];
if (!conf) throw new Error('未知 --env');

const env = loadEnv([conf.file, '.env']);
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
const bucket = env.SUPABASE_BUCKET_DRAWINGS || 'drawings';
const projectRef = new URL(url).hostname.split('.')[0];
const H = { apikey: key, Authorization: `Bearer ${key}`, 'User-Agent': 'curl/8.5.0', 'Content-Type': 'application/json' };

const restGet = async (p) => {
  const r = await fetch(`${url}/rest/v1${p}`, { headers: H });
  if (!r.ok) throw new Error(`GET ${p} ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
};

const listDir = async (prefix) => {
  const r = await fetch(`${url}/storage/v1/object/list/${bucket}`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({ prefix, limit: 1000, offset: 0, sortBy: { column: 'name', order: 'asc' } }),
  });
  if (!r.ok) throw new Error(`list ${bucket}/${prefix} ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
};

// 递归列对象（storage 的 list 只列一层）
const allObjects = async (prefix = '') => {
  const entries = await listDir(prefix);
  const out = [];
  for (const e of entries) {
    const full = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.id === null) out.push(...(await allObjects(full)));
    else out.push({ path: full, size: e.metadata?.size ?? null, updated: e.updated_at });
  }
  return out;
};

console.log(`\n=== ${conf.label} ${projectRef} · bucket=${bucket} ===`);
const drawings = await restGet('/drawings?select=id,drawing_no,file_path');
const cards = await restGet('/process_cards?select=id,card_no,drawing_id');
const objs = await allObjects('');
console.log(`storage 对象 ${objs.length} 个｜图纸 ${drawings.length} 张｜卡 ${cards.length} 张`);

const referenced = new Set(drawings.map((d) => d.file_path).filter(Boolean));
const orphans = objs.filter((o) => !referenced.has(o.path));
const missing = [...referenced].filter((p) => !objs.some((o) => o.path === p));
console.log(`被图纸引用 ${referenced.size}｜孤儿对象 ${orphans.length}｜引用但文件缺失 ${missing.length}`);
for (const o of orphans) console.log(`  · 孤儿 ${o.path} (${o.size ?? '?'}B)`);
for (const m of missing) console.log(`  · 缺文件 ${m}`);

// 向量体检
let emb = [];
try {
  emb = await restGet('/card_embeddings?select=card_id,created_at');
} catch (e) {
  console.log(`（card_embeddings 读取失败：${String(e.message).slice(0, 80)}）`);
}
if (emb.length) {
  const cardIds = new Set(cards.map((c) => c.id));
  const stale = emb.filter((e) => !cardIds.has(e.card_id));
  console.log(`向量 ${emb.length} 条｜失效（卡已不存在）${stale.length} 条`);
  if (stale.length) {
    const r = await fetch(`${url}/rest/v1/card_embeddings?card_id=in.(${stale.map((s) => `"${s.card_id}"`).join(',')})`, {
      method: doDelete ? 'DELETE' : 'GET',
      headers: H,
    });
    console.log(`  失效向量${doDelete ? '删除' : '存在'} → HTTP ${r.status}`);
  }
}

if (!orphans.length) {
  console.log('没有孤儿对象。');
  process.exit(0);
}

const outDir = path.join(webRoot, 'data', 'backup');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, `storage_orphans_${envName}_${DATE}.json`);
fs.writeFileSync(outFile, JSON.stringify({ env: envName, projectRef, bucket, date: DATE, orphans }, null, 2), 'utf8');
console.log(`\n孤儿清单：${path.relative(webRoot, outFile)}`);

if (!doDelete) {
  console.log('未加 --delete，只体检。');
  process.exit(0);
}

const r = await fetch(`${url}/storage/v1/object/${bucket}`, {
  method: 'DELETE',
  headers: H,
  body: JSON.stringify({ prefixes: orphans.map((o) => o.path) }),
});
console.log(`删除孤儿对象 → HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
const left = await allObjects('');
console.log(`删后 storage 对象 ${left.length} 个`);
