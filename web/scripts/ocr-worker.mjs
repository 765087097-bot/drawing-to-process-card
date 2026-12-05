#!/usr/bin/env node
/**
 * 本机识别工人（OCR worker）
 *
 * 作用：把「Vercel 上排队等待识别」的图纸，在你自己的电脑上解析掉。
 *
 * 为什么要它：Vercel 是无服务器函数，起不了 Python OCR 服务；而图纸又不能让公网进来。
 * 所以把方向反过来——不让 Vercel 调本机，让本机主动去 Supabase 里取任务：
 *
 *   Vercel 上传 → Storage + drawings.status='uploaded'
 *                          ↓（本机每 8 秒查一次，只出站 HTTPS）
 *   本机 POST http://127.0.0.1:3000/api/drawings/<id>/parse（复用线上同一套解析逻辑）
 *                          ↓
 *   OCR(127.0.0.1:8001) → DeepSeek 抽取 → drawing_fields，status='parsed'
 *
 * 所以本机需要同时跑两样东西：Next（3000）和 OCR 微服务（8001）。
 *
 * 用法：
 *   npm run worker            # 常驻轮询
 *   node scripts/ocr-worker.mjs --once    # 只跑一轮，适合排错
 *
 * 需要的环境变量（写在 web/.env.local）：
 *   WORKER_KEY          与 Next 侧一致，用于让 middleware 放行本机请求
 *   LOCAL_APP_URL       默认 http://127.0.0.1:3000
 *   WORKER_INTERVAL_MS  轮询间隔，默认 8000
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, '..');

/** 极简 .env 读取：只用 KEY=VALUE，忽略注释与空行，去掉成对引号。 */
function loadEnv(file, override = false) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i <= 0) continue;
    const k = t.slice(0, i).trim();
    let v = t.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (override || process.env[k] === undefined) process.env[k] = v;
  }
}

// 与 Next 的加载顺序保持一致：.env.local 先兜底，.env.development.local 覆盖它。
// 顺序弄反的后果很严重——worker 会去查另一个库（本地 .env.local 指向生产库，
// dev 实际跑的是测试库），结果永远取不到任务。
//
// --prod：只读 .env.local（生产库），配合本机 `npm start`（生产构建）使用，
// 用来给线上 pages.dev 上传的图纸做识别。--dev（默认）保留原来的开发库行为。
const PROD = process.argv.includes('--prod');
loadEnv(path.join(WEB, '.env.local'));
if (!PROD) loadEnv(path.join(WEB, '.env.development.local'), true);

const APP = (process.env.LOCAL_APP_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const KEY = (process.env.WORKER_KEY || '').trim();
const INTERVAL = Math.max(2000, Number(process.env.WORKER_INTERVAL_MS || 8000));
const BATCH = 3;
const ONCE = process.argv.includes('--once');

if (!KEY) {
  console.error('缺少 WORKER_KEY。请在 web/.env.local 里加一行 WORKER_KEY=<随机串>，并重启 dev。');
  process.exit(1);
}

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const ts = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });

/** 探测 Next 是否在跑：没跑就没必要取任务，避免把图纸标成失败。 */
async function appAlive() {
  try {
    const r = await fetch(`${APP}/api/health`, { signal: AbortSignal.timeout(3000) });
    return r.ok;
  } catch {
    return false;
  }
}

async function tick() {
  if (!(await appAlive())) {
    console.log(`[${ts()}] 本机 Next 没起来（${APP}），跳过本轮`);
    return 0;
  }

  const { data, error } = await db
    .from('drawings')
    .select('id, file_name, uploaded_at')
    .eq('status', 'uploaded')
    .order('uploaded_at', { ascending: true })
    .limit(BATCH);

  if (error) {
    console.error(`[${ts()}] 查询任务失败：${error.message}`);
    return 0;
  }
  if (!data?.length) return 0;

  for (const d of data) {
    const started = Date.now();
    console.log(`[${ts()}] 开始识别 ${d.file_name} (${d.id.slice(0, 8)})`);
    try {
      const r = await fetch(`${APP}/api/drawings/${d.id}/parse`, {
        method: 'POST',
        headers: { 'x-worker-key': KEY },
        signal: AbortSignal.timeout(300000),
      });
      const j = await r.json().catch(() => ({}));
      const secs = Math.round((Date.now() - started) / 1000);
      if (r.status === 409) {
        console.log(`[${ts()}] 跳过（${j.message ?? '状态冲突'}）`);
        continue;
      }
      if (j.ok && j.queued) {
        console.log(`[${ts()}] 仍在排队：${j.message ?? ''}`);
        continue;
      }
      if (!j.ok) {
        console.error(`[${ts()}] 识别失败 ${d.file_name}：HTTP ${r.status} ${j.message ?? ''}`);
        continue;
      }
      console.log(
        `[${ts()}] 识别完成 ${d.file_name}：${j.fieldCount} 个字段，均值 ${j.avgConfidence ?? '-'}，用时 ${secs}s`
      );

      // ── 自动流水线（autopilot）────────────────────────────────────────
      // 目标：上传之后不用人点，一路跑到「只剩需要判断的那几处」。
      //   ① 高置信字段（route=auto，且非 K1 关键字段）直接确认，人工只看黄/红；
      //   ② 立刻出工序卡草稿（规则校验在 generate 内部已经跑过）；
      //   ③ 有依据（needs_confirm=false）的工序自动确认，无依据的留给确认队列。
      // 自动确认全部记 reviewed_by='autopilot'，进确认队列可逐条改回，留痕不丢。
      const autoFields = await db
        .from('drawing_fields')
        .update({ review_status: 'confirmed', reviewed_by: 'autopilot', reviewed_at: new Date().toISOString() })
        .eq('drawing_id', d.id)
        .eq('review_status', 'pending')
        .eq('route', 'auto')
        .select('id');
      if (autoFields.error) {
        console.warn(`[${ts()}] 自动确认字段失败：${autoFields.error.message}`);
      }
      const autoN = autoFields.data?.length ?? 0;

      const gStart = Date.now();
      const gr = await fetch(`${APP}/api/drawings/${d.id}/generate`, {
        method: 'POST',
        headers: { 'x-worker-key': KEY },
        signal: AbortSignal.timeout(300000),
      });
      const gj = await gr.json().catch(() => ({}));
      if (!gj.ok) {
        console.error(`[${ts()}] 出卡失败 ${d.file_name}：HTTP ${gr.status} ${gj.message ?? ''}`);
        continue;
      }

      const autoSteps = await db
        .from('process_steps')
        .update({ step_status: 'confirmed', modified_by: 'autopilot', modified_at: new Date().toISOString() })
        .eq('card_id', gj.cardId)
        .eq('step_status', 'draft')
        .eq('needs_confirm', false)
        // 有依据但工时是空的，不算确认过：工时是排产输入，不能拿空值走
        .not('unit_time_min', 'is', null)
        .select('id');
      if (autoSteps.error) {
        console.warn(`[${ts()}] 自动确认工序失败：${autoSteps.error.message}`);
      }
      const stepN = autoSteps.data?.length ?? 0;

      console.log(
        `[${ts()}] 已出卡 ${gj.cardNo ?? ''}：${gj.stepCount ?? '?'} 道工序，` +
          `自动确认 ${autoN} 个字段 / ${stepN} 道工序，` +
          `留给你判断 ${gj.needsConfirm ?? 0} 道 + 待核对字段，出卡 ${Math.round((Date.now() - gStart) / 1000)}s`
      );
    } catch (e) {
      console.error(`[${ts()}] 请求异常 ${d.file_name}：${e.message}`);
    }
  }
  return data.length;
}

console.log(
  `[${ts()}] worker 启动：${APP}，间隔 ${INTERVAL / 1000}s，${ONCE ? '单轮' : '常驻'}，` +
    `目标库 ${PROD ? '生产库' : '开发库'}(${crypto.createHash('sha1').update(String(process.env.NEXT_PUBLIC_SUPABASE_URL)).digest('hex').slice(0, 8)})`
);

if (ONCE) {
  const n = await tick();
  console.log(`[${ts()}] 单轮结束，处理 ${n} 张`);
  process.exit(0);
}

let stopping = false;
process.on('SIGINT', () => {
  stopping = true;
  console.log(`\n[${ts()}] 收到 Ctrl+C，下一轮后退出`);
});

while (!stopping) {
  try {
    await tick();
  } catch (e) {
    console.error(`[${ts()}] 轮询异常：${e.message}`);
  }
  await new Promise((r) => setTimeout(r, INTERVAL));
}
