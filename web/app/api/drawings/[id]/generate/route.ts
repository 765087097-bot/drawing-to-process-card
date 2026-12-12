import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase/server';
import { currentUser } from '@/lib/env';
import { chatJSON, DeepSeekError } from '@/lib/ai/deepseek';
import { logAi, estimateCost } from '@/lib/ai/log';
import { findSimilarCards } from '@/lib/process/similar';
import { cardNoScheme } from '@/lib/process/card-no';
import { fieldSetHash } from '@/lib/process/field-set';
import { runRuleCheck } from '@/lib/process/validate';
import { buildCorrectionHintLines, collectCorrectionInsights } from '@/lib/process/feedback';
import {
  buildDrawingSummary,
  buildGeneratePrompt,
  equipmentAudit,
  validateDraft,
  type DraftStep,
} from '@/lib/process/generate';
import type { FieldSnapshot, DimensionSnapshot } from '@/lib/process/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const SYSTEM =
  '你是飞沃的机械加工工艺工程师，负责把客户图纸转成工序卡草稿。你只输出 JSON，不解释、不寒暄、不使用 markdown 代码块。你不编造图纸上没有的信息。';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 允许自动重建的卡状态：一旦进入编辑/签审/锁定，就不能被重新生成覆盖 */
const REPLACEABLE = ['generating', 'generated', 'rejected'];
const FINAL = [
  'draft',
  'editing',
  'pending_doc',
  'pending_review',
  'pending_quality',
  'pending_approve',
  'approved',
  'locked',
  'exported',
];

function fail(status: number, message: string, hint?: string) {
  return NextResponse.json({ ok: false, message, hint }, { status });
}

function stripFence(s: string): string {
  const t = s.trim();
  const m = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return m ? m[1] : t;
}

interface DbField {
  field_key: string;
  field_label: string | null;
  field_value: string | null;
  corrected_value: string | null;
  value_type: string;
  value_num: number | null;
  tol_upper: number | null;
  tol_lower: number | null;
  unit: string | null;
  review_status: string;
  seq: number;
}

export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  const drawingId = params.id;
  if (!UUID.test(drawingId)) return fail(400, '图纸 id 不合法');

  const db = supabaseAdmin();

  const { data: drawing, error: dErr } = await db
    .from('drawings')
    .select('id, drawing_no, part_name, status')
    .eq('id', drawingId)
    .maybeSingle();
  if (dErr) return fail(500, `查询图纸失败：${dErr.message}`);
  if (!drawing) return fail(404, '图纸不存在');

  // 本机自动流水线（worker）可以用未全核对的字段出草稿：
  // 草稿不是生效文件，未确认的字段会继续留在确认队列里等人拍板。
  // 人工在本站点击仍然必须先把字段核对完（reviewed），这条边界不放宽。
  const workerKey = (process.env.WORKER_KEY ?? '').trim();
  const fromWorker = Boolean(workerKey) && _req.headers.get('x-worker-key') === workerKey;
  if (!fromWorker && drawing.status !== 'reviewed' && drawing.status !== 'card_generated') {
    return fail(
      409,
      `当前状态「${drawing.status}」不能生成工序卡`,
      '必须先在核对页把字段全部确认（图纸状态变为 reviewed）'
    );
  }

  const { data: fieldRows, error: fErr } = await db
    .from('drawing_fields')
    .select(
      'field_key, field_label, field_value, corrected_value, value_type, value_num, tol_upper, tol_lower, unit, review_status, seq'
    )
    .eq('drawing_id', drawingId)
    .order('seq');
  if (fErr) return fail(500, `读取字段失败：${fErr.message}`);

  const all = (fieldRows ?? []) as DbField[];
  const pending = all.filter((f) => f.review_status === 'pending').length;
  // 人工站内操作仍然要求字段全部处理完；本机流水线可以先出草稿，
  // 未确认字段原样留在确认队列里，草稿在签审前不会被当成生效文件。
  if (pending > 0 && !fromWorker) {
    return fail(409, `还有 ${pending} 个字段未处理，不能生成工序卡`, '回到核对页完成确认后再生成');
  }

  // 人工确认值优先：corrected_value 是工艺员改过的值，AI 原值只用于算准确率
  const fields: FieldSnapshot[] = [];
  const dimensions: DimensionSnapshot[] = [];
  for (const f of all) {
    if (f.review_status === 'rejected') continue;
    const value = (f.corrected_value ?? f.field_value ?? '').trim();
    if (!value && f.value_num === null) continue;
    if (f.field_key === 'dimension') {
      if (f.value_num === null) continue;
      dimensions.push({
        nominal: Number(f.value_num),
        tolUpper: f.tol_upper === null ? null : Number(f.tol_upper),
        tolLower: f.tol_lower === null ? null : Number(f.tol_lower),
        unit: f.unit,
        order: f.seq,
      });
    } else {
      fields.push({
        key: f.field_key,
        label: f.field_label ?? f.field_key,
        value,
        unit: f.unit,
      });
    }
  }

  if (fields.length === 0 && dimensions.length === 0) {
    return fail(409, '该图纸没有已确认的字段，无法生成工序卡');
  }

  const { data: existingCards, error: cErr } = await db
    .from('process_cards')
    .select('id, card_no, status, card_version')
    .eq('drawing_id', drawingId);
  if (cErr) return fail(500, `查询已有工序卡失败：${cErr.message}`);

  const locked = (existingCards ?? []).find((c) => FINAL.includes(c.status as string));
  if (locked) {
    return fail(
      409,
      `该图纸已有生效或签审中的工序卡 ${locked.card_no}（v${locked.card_version}，${locked.status}）`,
      '不能重新生成覆盖。需要变更请到工序卡页点“发起改版”，新建版本后再签审。'
    );
  }

  // 覆盖未生效的旧草稿，避免同一图纸堆积多张 AI 草稿
  const replaceable = (existingCards ?? []).filter((c) => REPLACEABLE.includes(c.status as string));
  if (replaceable.length > 0) {
    const { error: delErr } = await db
      .from('process_cards')
      .delete()
      .in('id', replaceable.map((c) => c.id as string));
    if (delErr) return fail(500, `清理旧草稿失败：${delErr.message}`);
  }

  const traceId = crypto.randomUUID();
  const startedAt = Date.now();
  const user = currentUser();

  const material = fields.find((f) => f.key === 'material')?.value ?? null;
  // 图纸主表 part_name 可能为空（解析阶段没回填），用已确认字段里的零件名兜底，
  // 否则摘要里没有零件类型，embedding 会丢掉最关键的一维语义。
  const partName = drawing.part_name ?? fields.find((f) => f.key === 'part_name')?.value ?? null;
  const summary = buildDrawingSummary({
    partName,
    material,
    fields,
    dimensions,
  });

  // ---------- 1. 相似历史卡检索（向量优先，失败/无候选降级结构化） ----------
  let retrieval;
  try {
    retrieval = await findSimilarCards(db, {
      drawingId,
      traceId,
      drawingNo: drawing.drawing_no,
      partName,
      material,
      summary,
    });
  } catch (e) {
    return fail(500, `检索历史工序卡失败：${(e as Error).message}`);
  }

  // ---------- 2. 建卡（generating 状态，失败可回滚） ----------
  // 编号：JB/T 9166 标准格式（特征号 + 登记顺序号）优先；未配置代号时退回原 FW-…-GK- 格式
  const scheme = cardNoScheme();
  const prefix = scheme.prefix(drawing.drawing_no as string | null, drawing.part_name as string | null);
  const { data: siblings, error: sibErr } = await db
    .from('process_cards')
    .select('card_no')
    .like('card_no', `${prefix}%`);
  if (sibErr) return fail(500, `查询同类工序卡编号失败：${sibErr.message}`);
  let maxSeq = 0;
  for (const s of siblings ?? []) {
    const n = Number(String(s.card_no).slice(prefix.length));
    if (Number.isFinite(n)) maxSeq = Math.max(maxSeq, n);
  }
  const cardNo = `${prefix}${String(maxSeq + 1).padStart(scheme.width, '0')}`;
  const { data: card, error: insErr } = await db
    .from('process_cards')
    .insert({
      drawing_id: drawingId,
      card_no: cardNo,
      card_version: 1,
      status: 'generating',
      generated_by_ai: true,
      created_by: user,
      // 建卡时把"这版卡依据的字段集"固化下来；之后字段再变，页面就能判定此卡过期。
      rule_check: { field_set_hash: fieldSetHash(all) },
      similar_cases: {
        method: retrieval.method,
        note: retrieval.note,
        cases: retrieval.cases.map((c) => ({
          card_id: c.cardId,
          card_no: c.cardNo,
          drawing_no: c.drawingNo,
          similarity: c.similarity,
          quality: c.quality,
        })),
      },
    })
    .select('id')
    .single();
  if (insErr || !card) {
    return fail(500, `创建工序卡失败：${insErr?.message ?? '未返回 id'}`);
  }
  const cardId = card.id as string;

  const cleanup = async (message: string, status = 502) => {
    await db.from('process_cards').delete().eq('id', cardId);
    return fail(status, message);
  };

  // ---------- 3. 生成 ----------
  // 把真实的人工修正汇总成提醒；失败（如 005 未执行）不影响生成
  let correctionHints: string[] = [];
  try {
    const { insights } = await collectCorrectionInsights(db);
    correctionHints = buildCorrectionHintLines(insights);
  } catch (e) {
    console.warn('[generate] 读取修正反馈失败：', (e as Error).message);
  }

  const prompt = buildGeneratePrompt({
    drawingNo: drawing.drawing_no,
    partName,
    fields,
    dimensions,
    cases: retrieval.cases,
    correctionHints,
  });
  const tEnv = Number(process.env.DEEPSEEK_TEMPERATURE_GENERATE);
  const temperature = Number.isFinite(tEnv) && tEnv >= 0 ? tEnv : 0.2;

  let chat;
  try {
    chat = await chatJSON({ system: SYSTEM, user: prompt, temperature, maxTokens: 6000 });
  } catch (e) {
    const msg = (e as DeepSeekError).message;
    await logAi({
      traceId,
      drawingId,
      cardId,
      provider: 'deepseek',
      model: process.env.DEEPSEEK_MODEL ?? 'deepseek-chat',
      task: 'generate',
      latencyMs: Date.now() - startedAt,
      request: { promptChars: prompt.length, temperature, retrieval: retrieval.method },
      status: 'error',
      errorMessage: msg,
    });
    return cleanup(msg);
  }

  const aiLogId = await logAi({
    traceId,
    drawingId,
    cardId,
    provider: 'deepseek',
    model: chat.model,
    task: 'generate',
    promptTokens: chat.usage.prompt_tokens,
    completionTokens: chat.usage.completion_tokens,
    latencyMs: chat.latencyMs,
    costUsd: estimateCost(chat.usage.prompt_tokens, chat.usage.completion_tokens),
    request: {
      temperature,
      promptChars: prompt.length,
      retrieval: retrieval.method,
      similarCards: retrieval.cases.map((c) => c.cardNo),
      prompt,
    },
    response: { content: chat.content },
  });

  // ---------- 4. 校验 + 落库 ----------
  let modelJson: unknown;
  try {
    modelJson = JSON.parse(stripFence(chat.content));
  } catch {
    return cleanup('DeepSeek 返回的不是合法 JSON，本次草稿已丢弃（原始内容见 ai_logs.response）');
  }

  const allowedFields = new Map(fields.map((f) => [f.key, f.value]));
  let validated;
  try {
    validated = validateDraft(modelJson, { allowedFields, dimensions, cases: retrieval.cases });
  } catch (e) {
    return cleanup((e as Error).message);
  }

  const payload = validated.steps.map((s: DraftStep) => ({
    card_id: cardId,
    seq: s.seq,
    step_no: s.step_no,
    step_name: s.step_name,
    step_content: s.step_content,
    equipment: s.equipment,
    fixture: s.fixture,
    tool: s.tool,
    gauge: s.gauge,
    spindle_rpm: s.spindle_rpm,
    feed_rate: s.feed_rate,
    cut_depth: s.cut_depth,
    cooling: s.cooling,
    unit_time_min: s.unit_time_min,
    setup_time_min: s.setup_time_min,
    inspection_item: s.inspection_item,
    inspection_method: s.inspection_method,
    first_article: s.first_article,
    patrol_freq: s.patrol_freq,
    operator: s.operator,
    basis_type: s.basis_type,
    basis: s.basis,
    basis_ref: s.basis_ref,
  }));

  const { error: stepErr } = await db.from('process_steps').insert(payload);
  if (stepErr) return cleanup(`写入工序失败：${stepErr.message}`, 500);

  const { error: upErr } = await db
    .from('process_cards')
    .update({
      status: 'generated',
      ai_log_id: aiLogId,
      model_used: chat.model,
    })
    .eq('id', cardId);
  if (upErr) return cleanup(`更新工序卡状态失败：${upErr.message}`, 500);

  await db.from('drawings').update({ status: 'card_generated' }).eq('id', drawingId);

  // ---------- 5. 规则校验（R01–R20），结果写回卡片 ----------
  // 校验失败不影响草稿本身：草稿已经生成，规则没跑出来是系统问题，页面会提示重跑
  let rules: { blocked: number; warned: number; passed: number; skipped: number } | null = null;
  try {
    const r = await runRuleCheck(db, cardId);
    rules = { blocked: r.blocked, warned: r.warned, passed: r.passed, skipped: r.skipped };
  } catch (e) {
    console.error('[generate] 规则校验失败：', (e as Error).message);
  }

  const needsConfirm = validated.steps.filter((s) => s.basis_type === 'none').length;
  const audit = equipmentAudit(validated.steps);

  return NextResponse.json({
    ok: true,
    cardId,
    cardNo,
    cardNoScheme: scheme.mode,
    cardNoNote: scheme.note,
    cardVersion: 1,
    stepCount: validated.steps.length,
    needsConfirm,
    pendingFields: pending,
    basis: {
      history: validated.steps.filter((s) => s.basis_type === 'history').length,
      field: validated.steps.filter((s) => s.basis_type === 'field').length,
      none: needsConfirm,
    },
    equipment: audit,
    rules,
    retrieval: {
      method: retrieval.method,
      note: retrieval.note,
      count: retrieval.cases.length,
      cases: retrieval.cases.map((c) => ({
        cardNo: c.cardNo,
        drawingNo: c.drawingNo,
        partName: c.partName,
        similarity: c.similarity,
        quality: c.quality,
      })),
    },
    issues: validated.issues,
    warnings: validated.warnings,
    usage: chat.usage,
    elapsedMs: Date.now() - startedAt,
    traceId,
  });
}
