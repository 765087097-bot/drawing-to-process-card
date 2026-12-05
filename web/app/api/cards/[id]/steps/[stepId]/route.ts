import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { currentUser } from '@/lib/env';
import { runRuleCheck } from '@/lib/process/validate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 工艺员可编辑的工序字段：与 process_steps 列名一致 */
const TEXT_FIELDS = [
  'step_content',
  'equipment',
  'fixture',
  'tool',
  'gauge',
  'cooling',
  'inspection_item',
  'inspection_method',
  'patrol_freq',
] as const;
const NUM_FIELDS = [
  'spindle_rpm',
  'feed_rate',
  'cut_depth',
  'unit_time_min',
  'setup_time_min',
] as const;

const EDITABLE_STATUS = ['draft', 'generated', 'editing', 'rejected'];

function fail(status: number, message: string) {
  return NextResponse.json({ ok: false, message }, { status });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: { id: string; stepId: string } }
) {
  if (!UUID.test(params.id) || !UUID.test(params.stepId)) return fail(400, 'id 不合法');

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return fail(400, '请求体不是合法 JSON');
  }

  const db = supabaseAdmin();
  const { data: card, error: cErr } = await db
    .from('process_cards')
    .select('id, status')
    .eq('id', params.id)
    .maybeSingle();
  if (cErr) return fail(500, `读取工序卡失败：${cErr.message}`);
  if (!card) return fail(404, '工序卡不存在');
  if (!EDITABLE_STATUS.includes(card.status as string)) {
    return fail(409, `卡片状态「${card.status}」已不可编辑（提交审核后只能驳回，锁定后只能改版）`);
  }

  const { data: step, error: sErr } = await db
    .from('process_steps')
    .select('*')
    .eq('id', params.stepId)
    .eq('card_id', params.id)
    .maybeSingle();
  if (sErr) return fail(500, `读取工序失败：${sErr.message}`);
  if (!step) return fail(404, '工序不存在或不属于该工序卡');

  const patch: Record<string, unknown> = {};
  for (const key of TEXT_FIELDS) {
    if (!(key in body)) continue;
    const raw = body[key];
    const v = typeof raw === 'string' ? raw.trim() : '';
    patch[key] = v || null;
  }
  for (const key of NUM_FIELDS) {
    if (!(key in body)) continue;
    const raw = body[key];
    if (raw === null || raw === '' || raw === undefined) {
      patch[key] = null;
      continue;
    }
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return fail(400, `${key} 必须是非负数字`);
    patch[key] = n;
  }
  if ('first_article' in body) {
    patch.first_article =
      body.first_article === true || body.first_article === 'true'
        ? true
        : body.first_article === false || body.first_article === 'false'
          ? false
          : null;
  }
  if ('step_status' in body) {
    const st = String(body.step_status);
    if (!['confirmed', 'draft', 'modified'].includes(st)) return fail(400, 'step_status 不合法');
    patch.step_status = st;
  }

  if (Object.keys(patch).length === 0) return fail(400, '没有需要更新的字段');
  const contentChanged = Object.keys(patch).some((k) => k !== 'step_status');
  if (contentChanged && !('step_status' in patch)) patch.step_status = 'modified';

  const actor = String(body.actor ?? '').trim() || currentUser();
  patch.modified_by = actor;
  patch.modified_at = new Date().toISOString();

  const { data: updated, error: uErr } = await db
    .from('process_steps')
    .update(patch)
    .eq('id', params.stepId)
    .eq('card_id', params.id)
    .select('*')
    .single();
  if (uErr) return fail(500, `保存工序失败：${uErr.message}`);

  // 记录修改前/后值，供“AI 是否越用越准”和改进建议使用。
  // 005 未执行时表不存在：只记日志，不让保存工序失败。
  if (contentChanged) {
    const fmt = (v: unknown) =>
      v === null || v === undefined || v === ''
        ? null
        : typeof v === 'boolean'
          ? v
            ? '是'
            : '否'
          : String(v);
    const diffs = Object.keys(patch)
      .filter((k) => !['step_status', 'modified_by', 'modified_at'].includes(k))
      .map((field) => ({
        card_id: params.id,
        step_id: params.stepId,
        field,
        old_value: fmt((step as Record<string, unknown>)[field]),
        new_value: fmt(patch[field]),
        actor,
      }))
      .filter((d) => d.old_value !== d.new_value);
    if (diffs.length > 0) {
      const { error: eLog } = await db.from('step_edits').insert(diffs);
      if (eLog) console.warn('[steps] 写入修改记录失败（005 是否已执行？）：', eLog.message);
    }
  }

  // 内容改过 → 旧规则结论作废，立即重跑，避免页面展示过期结果
  let rules: { blocked: number; warned: number; passed: number; skipped: number } | null = null;
  if (contentChanged) {
    try {
      const r = await runRuleCheck(db, params.id);
      rules = { blocked: r.blocked, warned: r.warned, passed: r.passed, skipped: r.skipped };
    } catch (e) {
      console.error('[steps] 规则复检失败：', (e as Error).message);
    }
  }

  if (card.status === 'draft' || card.status === 'generated') {
    await db.from('process_cards').update({ status: 'editing' }).eq('id', params.id);
  }

  return NextResponse.json({ ok: true, step: updated, rules });
}
