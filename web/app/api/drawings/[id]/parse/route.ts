import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { supabaseAdmin, bucketDrawings } from '@/lib/supabase/server';
import { thresholds, uploadEnabled, opt } from '@/lib/env';
import { callOcrService, OcrError } from '@/lib/ai/ocr';
import { chatJSON, DeepSeekError } from '@/lib/ai/deepseek';
import { logAi, estimateCost } from '@/lib/ai/log';
import { buildExtractPrompt, buildDimensionPrompt, ocrToPromptText } from '@/lib/ai/fields';
import { buildRows, dimensionRows, pruneDetachedIntegers, type FieldRow } from '@/lib/ai/extract';
import { replaceDrawingFields } from '@/lib/db/replace-fields';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// 本地运行不限制；部署到 Vercel 时需按套餐调整（Hobby 60s / Pro 300s）
export const maxDuration = 300;

const SYSTEM = '你是机械图纸信息抽取引擎。你只输出 JSON，不解释、不寒暄、不使用 markdown 代码块。你的唯一信息来源是用户给出的 OCR 文本。';

const SYSTEM_DIM = '你是机械图纸尺寸抽取引擎。你只输出 JSON，不解释、不寒暄、不使用 markdown 代码块。你的唯一信息来源是用户给出的 OCR 文本。';

/** 只允许从这几个状态重新解析；已复核/已出卡/已确认的图纸重解析会丢掉人工成果 */
const REPARSABLE = new Set(['uploaded', 'parsed', 'failed']);

function fail(status: number, message: string, hint?: string) {
  return NextResponse.json({ ok: false, message, hint }, { status });
}

function stripFence(s: string): string {
  const t = s.trim();
  const m = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return m ? m[1] : t;
}

/**
 * 识别能力探活。
 *
 * 这套系统有两种运行形态：
 *   ① 本机：OCR 微服务就在 127.0.0.1:8001，直接识别；
 *   ② Vercel：没有也起不了 OCR 服务 → 把任务留在队列里，由本机 worker 取走。
 *
 * 判据是真去探一次 /health，而不是「有没有配 URL」：配了但服务没起来，
 * 同样要排队，否则用户只会看到一个说不清原因的 502。
 */
async function ocrReachable(): Promise<boolean> {
  const base = opt('OCR_SERVICE_URL', '').replace(/\/+$/, '');
  if (!base) return false;
  try {
    const r = await fetch(`${base}/health`, { cache: 'no-store', signal: AbortSignal.timeout(2500) });
    return r.ok;
  } catch {
    return false;
  }
}

export async function POST(_req: NextRequest, ctx: { params: { id: string } }) {
  if (!uploadEnabled()) {
    return fail(503, '演示版未开放识别，OCR/抽取仅在本地环境可用');
  }
  const drawingId = ctx.params.id;
  if (!/^[0-9a-f-]{36}$/i.test(drawingId)) {
    return fail(400, '图纸 id 不合法');
  }

  let db;
  try {
    db = supabaseAdmin();
  } catch (e) {
    return fail(500, (e as Error).message);
  }

  const { data: drawing, error: getErr } = await db
    .from('drawings')
    .select('id, file_name, file_path, mime_type, status, drawing_no, page_count')
    .eq('id', drawingId)
    .maybeSingle();

  if (getErr) return fail(500, `查询图纸失败：${getErr.message}`);
  if (!drawing) return fail(404, '图纸不存在');

  if (drawing.status === 'parsing') {
    return fail(409, '这张图纸正在解析中，请稍后刷新查看结果');
  }
  if (!REPARSABLE.has(drawing.status)) {
    return fail(
      409,
      `当前状态 ${drawing.status} 不允许重新解析`,
      '已复核或已出卡的图纸重新解析会覆盖人工核对结果。如需重来，请重新上传该文件。'
    );
  }

  const traceId = crypto.randomUUID();
  const startedAt = Date.now();
  const aiLogIds: string[] = [];

  // ---------- 0. 排队分支 ----------
  // OCR 不可达（典型：Vercel 上没有、也起不了 OCR）时不报失败，
  // 把图纸留在 'uploaded' —— 这个状态就是本机 worker 的任务队列。
  if (!(await ocrReachable())) {
    await db
      .from('drawings')
      .update({ status: 'uploaded', error_message: '等待本地工作站识别（任务已排队）' })
      .eq('id', drawingId);
    return NextResponse.json(
      {
        ok: true,
        queued: true,
        drawingId,
        message: '识别任务已排队：本机工作站巡检时会自动处理，处理完刷新本页即可看到字段',
      },
      { status: 202 }
    );
  }

  const markFailed = async (message: string) => {
    await db
      .from('drawings')
      .update({ status: 'failed', error_message: message.slice(0, 1000), parse_finished_at: new Date().toISOString() })
      .eq('id', drawingId);
  };

  await db
    .from('drawings')
    .update({
      status: 'parsing',
      error_message: null,
      parse_started_at: new Date().toISOString(),
      parse_finished_at: null,
    })
    .eq('id', drawingId);

  // ---------- 1. 取文件 ----------
  const { data: blob, error: dlErr } = await db.storage
    .from(bucketDrawings())
    .download(drawing.file_path);

  if (dlErr || !blob) {
    const msg = `从 Storage 取文件失败：${dlErr?.message ?? '空文件'}`;
    await markFailed(msg);
    return fail(500, msg);
  }
  const buf = Buffer.from(await blob.arrayBuffer());

  // ---------- 2. OCR（写一条 ai_logs） ----------
  let ocr;
  try {
    ocr = await callOcrService(buf, drawing.file_name, drawing.mime_type);
  } catch (e) {
    const msg = (e as OcrError).message;
    aiLogIds.push(
      (await logAi({
        traceId,
        drawingId,
        provider: 'paddleocr',
        model: 'rapidocr-ppocrv4',
        task: 'ocr',
        latencyMs: Date.now() - startedAt,
        costUsd: 0,
        request: { file: drawing.file_name, bytes: buf.length },
        status: 'error',
        errorMessage: msg,
      })) ?? ''
    );
    await markFailed(msg);
    return fail(502, msg);
  }

  const totalBlocks = ocr.pages.reduce((n, p) => n + p.blocks.length, 0);
  const ocrLogId = await logAi({
    traceId,
    drawingId,
    provider: 'paddleocr',
    model: ocr.engine,
    task: 'ocr',
    latencyMs: ocr.elapsedMs,
    costUsd: 0,
    request: {
      file: drawing.file_name,
      bytes: buf.length,
      pageCount: ocr.pageCount,
      maxChars: 14000,
    },
    response: {
      engine: ocr.engine,
      pageCount: ocr.pageCount,
      truncated: ocr.truncated,
      pages: ocr.pages.map((p) => ({
        page_no: p.page_no,
        source: p.source,
        width: p.width,
        height: p.height,
        blocks: p.blocks.length,
      })),
    },
  });
  if (ocrLogId) aiLogIds.push(ocrLogId);

  if (totalBlocks === 0) {
    const msg = 'OCR 没有识别出任何文字：图纸可能是空图或分辨率过低';
    await markFailed(msg);
    return fail(422, msg, '请换 200 dpi 以上、文字清晰的版本重新上传');
  }

  // ---------- 3. DeepSeek 结构化抽取（再写一条 ai_logs） ----------
  const { text, dropped } = ocrToPromptText(ocr.pages);
  const prompt = buildExtractPrompt({
    fileName: drawing.file_name,
    drawingNoHint: drawing.drawing_no ?? undefined,
    pageCount: ocr.pageCount,
    pageSources: [...new Set(ocr.pages.map((p) => p.source))],
    text,
    dropped,
  });

  const tEnv = Number(process.env.DEEPSEEK_TEMPERATURE_EXTRACT);
  const temperature = Number.isFinite(tEnv) && tEnv >= 0 ? tEnv : 0;

  let chat;
  try {
    chat = await chatJSON({ system: SYSTEM, user: prompt, temperature, maxTokens: 6000 });
  } catch (e) {
    const msg = (e as DeepSeekError).message;
    aiLogIds.push(
      (await logAi({
        traceId,
        drawingId,
        provider: 'deepseek',
        model: process.env.DEEPSEEK_MODEL ?? 'deepseek-chat',
        task: 'extract',
        latencyMs: Date.now() - startedAt,
        request: { promptChars: prompt.length },
        status: 'error',
        errorMessage: msg,
      })) ?? ''
    );
    await markFailed(msg);
    return fail(502, msg);
  }

  const extractLogId = await logAi({
    traceId,
    drawingId,
    provider: 'deepseek',
    model: chat.model,
    task: 'extract',
    promptTokens: chat.usage.prompt_tokens,
    completionTokens: chat.usage.completion_tokens,
    latencyMs: chat.latencyMs,
    costUsd: estimateCost(chat.usage.prompt_tokens, chat.usage.completion_tokens),
    request: {
      temperature,
      promptChars: prompt.length,
      ocrBlocks: totalBlocks,
      // 存完整 prompt 便于复现；内容只含图纸文本，前端与浏览器都拿不到
      prompt,
    },
    response: { content: chat.content },
  });
  if (extractLogId) aiLogIds.push(extractLogId);

  // ---------- 4. 校验 + 落库 ----------
  let modelJson: unknown;
  try {
    modelJson = JSON.parse(stripFence(chat.content));
  } catch {
    const msg = 'DeepSeek 返回的不是合法 JSON，已中止（原始内容见 ai_logs.response）';
    await markFailed(msg);
    return fail(502, msg);
  }

  const built = buildRows(modelJson, ocr.pages);

  // ---------- 4.1 第二遍：只抽尺寸 ----------
  // 第一遍模型倾向只挑带公差的尺寸，无公差的定位/外形尺寸会整批漏掉。
  // 单列一遍尺寸任务，再按 公称值+上下偏差 去重合并，把漏掉的补回来。
  // 这一遍失败不影响主流程：图纸仍然按第一遍结果落库。
  const dimPrompt = buildDimensionPrompt(text);
  try {
    const dimChat = await chatJSON({
      system: SYSTEM_DIM,
      user: dimPrompt,
      temperature,
      maxTokens: 3000,
    });
    aiLogIds.push(
      (await logAi({
        traceId,
        drawingId,
        provider: 'deepseek',
        model: dimChat.model,
        task: 'extract',
        promptTokens: dimChat.usage.prompt_tokens,
        completionTokens: dimChat.usage.completion_tokens,
        latencyMs: dimChat.latencyMs,
        costUsd: estimateCost(dimChat.usage.prompt_tokens, dimChat.usage.completion_tokens),
        request: { pass: 'dimensions', temperature, promptChars: dimPrompt.length },
        response: { content: dimChat.content },
      })) ?? ''
    );

    const dimJson = JSON.parse(stripFence(dimChat.content)) as { dimensions?: unknown };
    const extra = dimensionRows(dimJson.dimensions, ocr.pages, built.issues);

    const dimKey = (r: FieldRow) => `${r.value_num}|${r.tol_upper}|${r.tol_lower}`;
    const seen = new Set(
      built.rows.filter((r) => r.field_key === 'dimension').map(dimKey)
    );
    const merged = extra.filter((r) => {
      const k = dimKey(r);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });

    if (merged.length > 0) {
      built.rows.push(...merged);
      let seq = 0;
      for (const r of built.rows) {
        if (r.field_key === 'dimension') r.seq = ++seq;
      }
    }
  } catch (e) {
    console.warn(`[parse] 第二遍尺寸补抽失败，沿用第一遍结果：${(e as Error).message}`);
  }

  // 分块 OCR 会把零件位号/技术要求编号识别成孤立小整数，模型易误当尺寸，这里按几何邻近过滤
  const beforePrune = built.rows.length;
  built.rows = pruneDetachedIntegers(built.rows, ocr.pages);
  if (built.rows.length !== beforePrune) {
    let seq = 0;
    for (const r of built.rows) {
      if (r.field_key === 'dimension') r.seq = ++seq;
    }
  }

  // 重新解析：清旧写新必须原子。原来 delete→insert 两步，insert 失败就把该图字段清零了。
  const payload = built.rows.map((r) => ({
    seq: r.seq,
    field_key: r.field_key,
    field_label: r.field_label,
    field_value: r.field_value,
    raw_text: r.raw_text,
    value_type: r.value_type,
    value_num: r.value_num,
    tol_upper: r.tol_upper,
    tol_lower: r.tol_lower,
    unit: r.unit,
    is_key_field: r.is_key_field,
    confidence: r.confidence,
    page_no: r.page_no,
    bbox: r.bbox,
    review_note: r.review_note,
  }));
  try {
    await replaceDrawingFields(db, drawingId, payload);
  } catch (e) {
    const msg = (e as Error).message;
    await markFailed(msg);
    return fail(500, msg, '旧字段已回滚或已备份，可安全重试');
  }

  // 分流统计（与数据库生成列 route 的判定保持一致，仅用于本次返回）
  const auto = thresholds.auto;
  const yellow = thresholds.yellow;
  const byRoute = { auto: 0, yellow: 0, manual: 0 };
  for (const r of built.rows) {
    if (r.field_value === null || r.is_key_field || r.confidence === null) byRoute.manual++;
    else if (r.confidence >= auto) byRoute.auto++;
    else if (r.confidence >= yellow) byRoute.yellow++;
    else byRoute.manual++;
  }

  const confs = built.rows.map((r) => r.confidence).filter((c): c is number => c !== null);
  const avgConfidence = confs.length
    ? Math.round((confs.reduce((a, b) => a + b, 0) / confs.length) * 1000) / 1000
    : null;

  const drawingNoRow = built.rows.find((r) => r.field_key === 'drawing_no' && r.field_value);
  const update: Record<string, unknown> = {
    status: 'parsed',
    ocr_engine: ocr.engine,
    page_count: Math.max(1, ocr.pageCount),
    avg_confidence: avgConfidence,
    parse_finished_at: new Date().toISOString(),
    error_message: null,
  };
  if (!drawing.drawing_no && drawingNoRow?.field_value) {
    update.drawing_no = drawingNoRow.field_value;
  }
  const { error: upErr } = await db.from('drawings').update(update).eq('id', drawingId);
  if (upErr) {
    const msg = `更新图纸状态失败：${upErr.message}`;
    await markFailed(msg);
    return fail(500, msg);
  }

  return NextResponse.json({
    ok: true,
    drawingId,
    engine: ocr.engine,
    pageCount: ocr.pageCount,
    truncated: ocr.truncated,
    fieldCount: built.rows.length,
    byRoute,
    avgConfidence,
    missingKeyFields: built.missingKeyFields,
    lowConfidence: built.rows
      .filter((r) => r.field_value !== null && (r.confidence === null || r.confidence < yellow))
      .map((r) => ({ label: r.field_label, value: r.field_value, confidence: r.confidence })),
    issues: built.issues,
    unknownKeys: built.unknownKeys,
    aiLogIds: aiLogIds.filter(Boolean),
    elapsedMs: Date.now() - startedAt,
    traceId,
  });
}
