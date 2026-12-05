#!/usr/bin/env node
/**
 * 端到端批量评测：真实图纸 → 识别 → 抽取 → 落库 → 指标
 *
 * 目的：把「一张图纸要多久、出多少字段、其中多少必须人工、多少没有图上证据」
 * 这些数字测出来，而不是靠感觉。
 *
 * 每张图走的是和线上完全相同的路径：
 *   Storage 上传 → drawings.status='uploaded' → POST /api/drawings/<id>/parse
 *   → OCR(8001) → DeepSeek 两遍 → drawing_fields
 * 测完删掉临时记录（可选保留，便于人工复核）。
 *
 * 用法：
 *   node scripts/eval-batch.mjs --dir "<图纸目录>" --count 10
 *   node scripts/eval-batch.mjs --dir "<图纸目录>" --files DWG-0001_p1.png,DWG-0002_p1.png
 *
 * 输出：_work/eval/eval-<时间>.json 和 .csv
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, '..');
const ROOT = path.resolve(WEB, '..');

function loadEnv(file, override = false) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i <= 0) continue;
    const k = t.slice(0, i).trim();
    let v = t.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (override || process.env[k] === undefined) process.env[k] = v;
  }
}
loadEnv(path.join(WEB, '.env.local'));
loadEnv(path.join(WEB, '.env.development.local'), true);

const SB = process.env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/+$/, '');
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const APP = (process.env.LOCAL_APP_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const WKEY = (process.env.WORKER_KEY || '').trim();
const BUCKET = process.env.SUPABASE_BUCKET_DRAWINGS || 'drawings';

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : def;
};
const DIR = arg('dir', '');
const COUNT = Number(arg('count', 10));
const ONLY = (arg('files', '') || '').split(',').map((s) => s.trim()).filter(Boolean);
const KEEP = args.includes('--keep');
/** --dump：把每张的字段明细一起写进报告，供生成盲标表用 */
const DUMP = args.includes('--dump');

const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'User-Agent': 'curl/8.5.0' };

if (!DIR) {
  console.error('缺少 --dir <图纸目录>');
  process.exit(1);
}
if (!WKEY) {
  console.error('缺少 WORKER_KEY（web/.env.local）');
  process.exit(1);
}

async function api(pathAndQuery, init = {}) {
  const r = await fetch(`${SB}${pathAndQuery}`, { ...init, headers: { ...H, ...(init.headers || {}) } });
  const text = await r.text();
  if (!r.ok) throw new Error(`${r.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

async function upload(name, buf) {
  const id = crypto.randomUUID();
  const key = `${id}/${name}`;
  const r = await fetch(`${SB}/storage/v1/object/${BUCKET}/${encodeURI(key)}`, {
    method: 'POST',
    headers: { ...H, 'Content-Type': 'image/png', 'x-upsert': 'true' },
    body: buf,
  });
  if (!r.ok) throw new Error(`上传失败 ${r.status} ${(await r.text()).slice(0, 160)}`);
  return { id, key };
}

async function removeObject(key) {
  await fetch(`${SB}/storage/v1/object/${BUCKET}/${encodeURI(key)}`, { method: 'DELETE', headers: H }).catch(() => {});
}

async function parseOne(file, buf) {
  const started = Date.now();
  const { id, key } = await upload(file, buf);
  const row = {
    id,
    file_name: file,
    file_path: key,
    mime_type: 'image/png',
    size_bytes: buf.length,
    page_count: 1,
    status: 'uploaded',
    uploaded_by: 'eval-batch',
  };
  await api('/rest/v1/drawings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify(row),
  });

  const t0 = Date.now();
  const pr = await fetch(`${APP}/api/drawings/${id}/parse`, {
    method: 'POST',
    headers: { 'x-worker-key': WKEY },
    signal: AbortSignal.timeout(300000),
  });
  const pj = await pr.json().catch(() => ({}));
  const parseMs = Date.now() - t0;

  const fields = await api(
    `/rest/v1/drawing_fields?select=field_key,field_value,route,confidence,is_key_field,bbox,raw_text&drawing_id=eq.${id}`
  );
  const logs = await api(
    `/rest/v1/ai_logs?select=task,latency_ms,status,error_message&drawing_id=eq.${id}`
  );
  const d = (await api(`/rest/v1/drawings?select=status,avg_confidence,page_count,ocr_engine,error_message&id=eq.${id}`))[0];

  const confs = fields.map((f) => f.confidence).filter((c) => c !== null && c !== undefined);
  const route = (k) => fields.filter((f) => f.route === k).length;
  const noEvidence = fields.filter((f) => !f.bbox).length;
  const nullValue = fields.filter((f) => f.field_value === null).length;

  const out = {
    file,
    ok: Boolean(pj.ok),
    httpStatus: pr.status,
    queued: Boolean(pj.queued),
    status: d?.status,
    fields: fields.length,
    route: { auto: route('auto'), yellow: route('yellow'), manual: route('manual') },
    keyFields: fields.filter((f) => f.is_key_field).length,
    noEvidence,
    nullValue,
    avgConf: d?.avg_confidence,
    confMin: confs.length ? Math.min(...confs) : null,
    confMedian: confs.length ? [...confs].sort((a, b) => a - b)[Math.floor(confs.length / 2)] : null,
    ocrMs: (logs.find((l) => l.task === 'ocr') || {}).latency_ms ?? null,
    extractMs: logs.filter((l) => l.task === 'extract').reduce((n, l) => n + (l.latency_ms || 0), 0) || null,
    parseMs,
    wallMs: Date.now() - started,
    error: pj.message || null,
    drawingId: id,
    filePath: key,
  };
  if (DUMP) {
    out.fieldsDetail = fields.map((f) => ({
      key: f.field_key,
      value: f.field_value,
      route: f.route,
      conf: f.confidence,
      keyField: f.is_key_field,
      bbox: f.bbox,
      evidence: Boolean(f.raw_text),
    }));
  }

  if (!KEEP) {
    await api(`/rest/v1/drawing_fields?drawing_id=eq.${id}`, { method: 'DELETE' }).catch(() => {});
    await api(`/rest/v1/drawings?id=eq.${id}`, { method: 'DELETE' }).catch(() => {});
    await removeObject(key);
  }
  return out;
}

const files = ONLY.length
  ? ONLY
  : (await fsp.readdir(DIR)).filter((f) => f.endsWith('.png')).sort().slice(0, COUNT);

const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
const outDir = path.join(ROOT, '_work', 'eval');
await fsp.mkdir(outDir, { recursive: true });

const rows = [];
for (const f of files) {
  const p = path.join(DIR, f);
  if (!fs.existsSync(p)) {
    console.log(`[跳过] 找不到 ${f}`);
    continue;
  }
  process.stdout.write(`[${rows.length + 1}/${files.length}] ${f} ... `);
  try {
    const r = await parseOne(f, await fsp.readFile(p));
    rows.push(r);
    console.log(
      `${r.ok ? 'ok' : 'FAIL'} 字段 ${r.fields} 人工 ${r.route.manual} 无证据 ${r.noEvidence} 耗时 ${(r.parseMs / 1000).toFixed(0)}s`
    );
  } catch (e) {
    rows.push({ file: f, ok: false, error: e.message });
    console.log('ERR ' + e.message.slice(0, 100));
  }
}

const ok = rows.filter((r) => r.ok);
const sum = (arr) => arr.reduce((a, b) => a + (b || 0), 0);
const summary = {
    stamp,
    files: rows.length,
    ok: ok.length,
    avgFields: ok.length ? +(sum(ok.map((r) => r.fields)) / ok.length).toFixed(1) : 0,
    avgManual: ok.length ? +(sum(ok.map((r) => r.route.manual)) / ok.length).toFixed(1) : 0,
    avgNoEvidence: ok.length ? +(sum(ok.map((r) => r.noEvidence)) / ok.length).toFixed(1) : 0,
    avgParseSec: ok.length ? +(sum(ok.map((r) => r.parseMs)) / ok.length / 1000).toFixed(1) : 0,
    avgOcrSec: ok.length ? +(sum(ok.map((r) => r.ocrMs)) / ok.length / 1000).toFixed(1) : 0,
    avgExtractSec: ok.length ? +(sum(ok.map((r) => r.extractMs)) / ok.length / 1000).toFixed(1) : 0,
    avgConf: ok.length ? +(sum(ok.map((r) => r.avgConf)) / ok.length).toFixed(3) : 0,
    manualRate: ok.length ? +(sum(ok.map((r) => r.route.manual)) / Math.max(1, sum(ok.map((r) => r.fields))) * 100).toFixed(1) : 0,
    noEvidenceRate: ok.length ? +(sum(ok.map((r) => r.noEvidence)) / Math.max(1, sum(ok.map((r) => r.fields))) * 100).toFixed(1) : 0,
};

const base = path.join(outDir, `eval-${stamp}`);
await fsp.writeFile(base + '.json', JSON.stringify({ summary, rows }, null, 2), 'utf8');

const cols = ['file', 'ok', 'fields', 'keyFields', 'noEvidence', 'nullValue', 'avgConf', 'confMedian', 'ocrMs', 'extractMs', 'parseMs', 'status', 'error'];
const csv = [
  cols.join(','),
  ...rows.map((r) => cols.map((c) => JSON.stringify(r[c] ?? '')).join(',')),
].join('\n');
await fsp.writeFile(base + '.csv', csv, 'utf8');

console.log('\n=== 汇总 ===');
console.log(JSON.stringify(summary, null, 2));
console.log(`\n报告：${base}.json / .csv`);
