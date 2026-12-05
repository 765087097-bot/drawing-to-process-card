#!/usr/bin/env node
/**
 * 豆包视觉通道批量预测（评测用）
 *
 * 为什么单独写：线上 /api/drawings/[id]/extract 要过中间件、要写库，
 * 评测只需要「图 → 预测长表」，不该碰业务库。这里直接走 ARK，
 * prompt / 解析 / 行结构全部来自生产代码（tsc 编到 .probe/out 再 import），
 * 保证评的就是线上那一套，不是另写一份。
 *
 * 输出：.probe/预测_豆包.csv（列与 batch_eval.py --provider csv 一致）
 * 缓存：.probe/cache/<drawing_no>.json（重跑跳过已完成的图，省钱）
 *
 * 只输出 13 个文本字段：豆包 prompt 里没有「外径/内孔/厚度/孔数…」这些几何字段，
 * 它们在生产链路里来自 dimensions 数组再经规则归位，评测时若混进来会被判成漏识，
 * 反而看不清这次要验证的东西（尺寸有没有被解析回来）。几何字段单独在报告里说。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

for (const f of ['out/doubao-extract.js']) {
  const p = path.join(here, f);
  const fixed = fs
    .readFileSync(p, 'utf8')
    .replace("'@/lib/ai/fields'", "'./fields.js'")
    .replace("'@/lib/ai/image-size'", "'./image-size.js'");
  fs.writeFileSync(p, fixed);
}
const { buildVisionPrompt, parseDoubaoJson, toFieldRows } = await import('./out/doubao-extract.js');
const { imageSize } = await import('./out/image-size.js');

const webRoot = path.resolve(here, '..');
const projRoot = path.resolve(webRoot, '..');
const dataDir = path.join(projRoot, 'AI原生人才计划', '法兰盘合成数据集-v1');
const outDir = here;
const cacheDir = path.join(here, 'cache');
fs.mkdirSync(cacheDir, { recursive: true });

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
const env = loadEnv(['.env.local', '.env.development.local', '.env']);
const apiKey = (env.ARK_API_KEY || env.DOUBAO_API_KEY || '').trim();
const base = (env.ARK_BASE_URL || env.DOUBAO_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3').replace(/\/+$/, '');
const model = env.ARK_VISION_MODEL || env.DOUBAO_VISION_MODEL || 'doubao-seed-2-1-lite-260915';
if (!apiKey) {
  console.error('没有 ARK_API_KEY');
  process.exit(1);
}

const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const limit = Number(arg('--limit', '100'));
const concurrency = Number(arg('--concurrency', '2'));

// 豆包字段键 → batch_eval 的中文字段名（只保留 13 个文本字段）
const KEY_TO_LABEL = {
  drawing_no: '图号',
  part_name: '零件名称',
  drawing_version: '图纸版本',
  material: '材料牌号',
  unit_system: '单位制式',
  scale: '比例',
  sheet_size: '图幅',
  general_tolerance: '通用公差标准',
  heat_treatment: '热处理',
  surface_treatment: '表面处理',
  surface_roughness: '表面粗糙度',
  quantity: '数量/批量',
  thread: '螺纹/连接规格',
};

/** 只做"同一事实的不同写法"归一，不做语义补全（补全就是作弊） */
function normValue(label, v) {
  if (!v) return '';
  let s = String(v).trim();
  if (label === '数量/批量') {
    const m = s.match(/\d+/);
    return m ? m[0] : s;
  }
  if (label === '通用公差标准') return s.replace(/\s+/g, '');
  if (label === '表面粗糙度') return s.replace(/\s+/g, '');
  if (label === '图纸版本') return s.toLowerCase();
  if (label === '比例') return s.replace(/\s+/g, '');
  return s;
}

async function callArk(prompt, dataUrl) {
  const body = {
    model,
    messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: dataUrl } }] }],
    temperature: 0.1,
    max_tokens: 6000,
    response_format: { type: 'json_object' },
    stream: false,
    thinking: { type: 'disabled' },
  };
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} ${text.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  const json = JSON.parse(text);
  return { content: json.choices?.[0]?.message?.content ?? '', usage: json.usage ?? {} };
}

const files = fs
  .readdirSync(path.join(dataDir, 'images'))
  .filter((f) => /\.(png|jpe?g)$/i.test(f))
  .sort()
  .slice(0, limit);

const results = [];
let done = 0;
let dimsTotal = 0;
let zeroDim = 0;

async function runOne(file) {
  const no = file.split('_')[0];
  const cachePath = path.join(cacheDir, `${no}.json`);
  if (fs.existsSync(cachePath)) {
    const c = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    results.push(c);
    dimsTotal += c.dimensions.length;
    if (c.dimensions.length === 0) zeroDim++;
    done++;
    process.stdout.write(`\r[${done}/${files.length}] ${no} 缓存命中 dims=${c.dimensions.length}   `);
    return;
  }
  const fp = path.join(dataDir, 'images', file);
  const bytes = fs.readFileSync(fp);
  const size = imageSize(bytes);
  const mime = /\.jpe?g$/i.test(file) ? 'image/jpeg' : 'image/png';
  const prompt = buildVisionPrompt({ fileName: file, pageCount: 1 });

  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await callArk(prompt, `data:${mime};base64,${bytes.toString('base64')}`);
      const payload = parseDoubaoJson(r.content);
      const rows = toFieldRows(payload, size);
      const rec = {
        drawing_no: no,
        dimensions: payload.dimensions.map((d) => ({ nominal: d.nominal, up: d.tol_upper ?? null, lo: d.tol_lower ?? null, raw: d.raw ?? null })),
        rows: Object.entries(KEY_TO_LABEL)
          .map(([k, label]) => {
            const row = rows.find((x) => x.field_key === k);
            if (!row || !row.field_value) return null;
            return {
              label,
              value: normValue(label, row.field_value),
              num: row.value_num ?? '',
              up: row.tol_upper ?? '',
              lo: row.tol_lower ?? '',
              unit: row.unit ?? '',
              conf: row.confidence ?? '',
            };
          })
          .filter(Boolean),
        usage: r.usage,
      };
      // 原始返回也留一份，便于事后查是不是又出现了 dimensions 位置漂移
      fs.writeFileSync(cachePath.replace(/\.json$/, '.raw.json'), JSON.stringify({ raw: r.content }, null, 2));
      fs.writeFileSync(cachePath, JSON.stringify(rec, null, 2));
      results.push(rec);
      dimsTotal += rec.dimensions.length;
      if (rec.dimensions.length === 0) zeroDim++;
      done++;
      process.stdout.write(`\r[${done}/${files.length}] ${no} dims=${rec.dimensions.length} fields=${rec.rows.length}   `);
      return;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
  }
  console.log(`\n${no} 失败：${lastErr?.message}`);
  results.push({ drawing_no: no, dimensions: [], rows: [], error: lastErr?.message });
  dimsTotal += 0;
  zeroDim++;
  done++;
}

const queue = [...files];
async function worker() {
  while (queue.length) {
    const f = queue.shift();
    await runOne(f);
  }
}
await Promise.all(Array.from({ length: concurrency }, () => worker()));

results.sort((a, b) => a.drawing_no.localeCompare(b.drawing_no));
const csvPath = path.join(outDir, '预测_豆包.csv');
const lines = ['drawing_no,field_label,value,num,tol_upper,tol_lower,unit'];
for (const r of results) {
  for (const row of r.rows) {
    const esc = (v) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    lines.push([r.drawing_no, row.label, row.value, row.num, row.up, row.lo, row.unit].map(esc).join(','));
  }
}
fs.writeFileSync(csvPath, '\ufeff' + lines.join('\n'), 'utf8');

console.log(`\n完成 ${results.length} 张；尺寸合计 ${dimsTotal} 条，尺寸为 0 的图 ${zeroDim} 张`);
console.log(`预测长表：${csvPath}`);
