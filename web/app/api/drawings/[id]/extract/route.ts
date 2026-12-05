import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { opt } from '@/lib/env';
import { visionStatus, visionJSON, visionSourceLabel, VisionError } from '@/lib/ai/vision';
import { buildVisionPrompt, parseDoubaoJson, toFieldRows, toLongRows } from '@/lib/ai/doubao-extract';
import { imageSize } from '@/lib/ai/image-size';
import { replaceDrawingFields } from '@/lib/db/replace-fields';
import { logAi } from '@/lib/ai/log';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const UUID = /^[0-9a-f-]{36}$/i;
const REPARSABLE = new Set(['uploaded', 'failed', 'parsed']);
const MAX_BYTES = 8 * 1024 * 1024;

function fail(status: number, message: string, hint?: string) {
  return NextResponse.json({ ok: false, message, hint }, { status });
}

/**
 * POST /api/drawings/[id]/extract
 * 视觉直读：图 → 23/17 字段 + 尺寸 → 写 drawing_fields → 返回长表。
 * 与 /parse 的区别：/parse 是 OCR 文本 + DeepSeek；这里是整图 + 视觉模型（默认 DeepSeek 多模态）。
 * 两条通道写同一张表，所以核对/出卡/签审页面不用改。
 */
export async function POST(req: NextRequest, ctx: { params: { id: string } }) {
  const id = ctx.params.id;
  if (!UUID.test(id)) return fail(400, '图纸 id 不合法');

  const status = visionStatus();
  if (!status.configured) {
    return fail(
      503,
      `${status.provider} 还没接入：缺少 API Key`,
      `在 web/.env.local 里补对应的 key（当前选择的是 ${status.provider}），重启 dev 服务。没 key 时请继续用「OCR+规则」通道。`
    );
  }

  let db;
  try {
    db = supabaseAdmin();
  } catch (e) {
    return fail(500, (e as Error).message);
  }

  const { data: drawing, error: dErr } = await db
    .from('drawings')
    .select('id, drawing_no, file_name, file_path, mime_type, status, page_count')
    .eq('id', id)
    .maybeSingle();
  if (dErr) return fail(500, `查询图纸失败：${dErr.message}`);
  if (!drawing) return fail(404, '图纸不存在');
  if (!REPARSABLE.has(String(drawing.status))) {
    return fail(409, `当前状态 ${drawing.status} 不允许重抽`, '已核对/已出卡的图纸重抽会覆盖人工结果，请重新上传');
  }

  const path = String(drawing.file_path ?? '');
  if (!path) return fail(400, '这张图纸没有存储路径');

  const bucket = opt('SUPABASE_BUCKET_DRAWINGS', 'drawings');
  const { data: blob, error: sErr } = await db.storage.from(bucket).download(path);
  if (sErr || !blob) return fail(500, `下载图纸失败：${sErr?.message ?? '空文件'}`);
  if (blob.size > MAX_BYTES) {
    return fail(413, `图片 ${(blob.size / 1024 / 1024).toFixed(1)} MB，超过 8 MB`, '先压到 2000px 宽或转 JPG 再上传');
  }
  const mime = String(drawing.mime_type ?? 'image/png');
  if (!/^image\//.test(mime)) {
    return fail(415, `视觉通道只收图片，当前是 ${mime}`, 'PDF 请先用「OCR+规则」通道（本地会把每页转图）');
  }
  const bytes = Buffer.from(await blob.arrayBuffer());
  const base64 = bytes.toString('base64');
  const dataUrl = `data:${mime};base64,${base64}`;

  const prompt = buildVisionPrompt({
    fileName: String(drawing.file_name ?? 'drawing'),
    drawingNoHint: (drawing.drawing_no as string | null) ?? null,
    pageCount: Number(drawing.page_count ?? 1),
  });

  const traceId = crypto.randomUUID();
  const started = Date.now();
  let result;
  try {
    result = await visionJSON({ prompt, images: [dataUrl], temperature: 0.1, maxTokens: 6000 });
  } catch (e) {
    const err = e as VisionError;
    await logAi({
      traceId,
      drawingId: id,
      provider: 'vlm',
      model: status.visionModel,
      task: 'extract',
      latencyMs: Date.now() - started,
      status: 'error',
      errorMessage: `${err.name}: ${err.message}`,
      request: { mode: 'vision', provider: status.provider, bytes: blob.size },
    });
    return fail(err.status || 502, err.message, err.hint);
  }

  let payload;
  try {
    payload = parseDoubaoJson(result.content);
  } catch (e) {
    await logAi({
      traceId,
      drawingId: id,
      provider: 'vlm',
      model: result.model,
      task: 'extract',
      promptTokens: result.usage.prompt_tokens,
      completionTokens: result.usage.completion_tokens,
      latencyMs: result.latencyMs,
      status: 'error',
      errorMessage: (e as Error).message,
      request: { mode: 'vision', provider: status.provider, bytes: blob.size },
      response: result.content.slice(0, 2000),
    });
    return fail(502, `视觉模型返回解析失败：${(e as Error).message}`, '可重试一次；连续失败就把这段原文发我，改 prompt');
  }

  const rows = toFieldRows(payload, imageSize(bytes), visionSourceLabel());
  if (rows.length === 0) {
    return fail(422, '视觉模型没有抽到任何字段', '图可能不清晰或不是图纸；换一张或先走 OCR 通道看文本层能否读到字');
  }

  // route 列在库里是受控写入的（直接给值会被 PostgreSQL 拒：cannot insert a non-DEFAULT value），
  // 所以来源不写 route，靠 toFieldRows 里写的 review_note「<provider>视觉直读」来标记，读侧据此判定。
  let write;
  try {
    write = await replaceDrawingFields(db, id, rows as unknown as Record<string, unknown>[]);
  } catch (e) {
    return fail(500, (e as Error).message, '旧字段已回滚或已备份，可安全重试');
  }

  const confs = rows.map((r) => r.confidence).filter((v): v is number => typeof v === 'number');
  const avg = confs.length ? confs.reduce((a, b) => a + b, 0) / confs.length : null;

  await db
    .from('drawings')
    .update({
      status: 'parsed',
      avg_confidence: avg,
      parse_finished_at: new Date().toISOString(),
      error_message: null,
    })
    .eq('id', id);

  await logAi({
    traceId,
    drawingId: id,
    provider: 'vlm',
    model: result.model,
    task: 'extract',
    promptTokens: result.usage.prompt_tokens,
    completionTokens: result.usage.completion_tokens,
    latencyMs: result.latencyMs,
    request: { mode: 'vision', provider: status.provider, bytes: blob.size, fields: rows.length },
    response: { fields: rows.length, dims: payload.dimensions.length, avgConfidence: avg },
  });

  const drawingNo = (drawing.drawing_no as string | null) ?? String(drawing.file_name ?? id.slice(0, 8));
  return NextResponse.json({
    ok: true,
    provider: status.provider,
    model: result.model,
    latencyMs: result.latencyMs,
    usage: result.usage,
    fieldCount: rows.length,
    dimensionCount: payload.dimensions.length,
    avgConfidence: avg,
    bboxCount: rows.filter((r) => Array.isArray(r.bbox)).length,
    write: { mode: write.mode, note: write.note },
    longTable: toLongRows(drawingNo, rows, status.provider),
    traceId,
  });
}

export async function GET() {
  return NextResponse.json({ ok: true, ...visionStatus() });
}
