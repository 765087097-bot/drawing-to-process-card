import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * 对话页的只读工具集
 *
 * 原则（对齐老师 L1「契约」与 L4「回答里能追到规则和参数」）：
 *  1. 工具**只读**，不提供任何写操作 —— 对话页不能成为绕过签审的后门；
 *  2. 每个结果都带 evidence（来自哪张表/哪些行），回答必须能指回去；
 *  3. 查不到就说"没有这条数据"，不猜。
 *
 * 为什么不把整库塞进 prompt：一是贵，二是模型会开始"脑补"库里没有的卡。
 * 让它先说要查什么，再由工具给它真数据，才有得追。
 */

export interface ToolResult {
  ok: boolean;
  /** 给模型看的紧凑 JSON */
  data: unknown;
  /** 给人看的证据说明（页面展示） */
  evidence: string;
  /** 数据缺口，写进回答的「限制」 */
  limitations?: string[];
}

export const TOOL_NAMES = [
  'pending_queue',
  'find_drawing',
  'drawing_fields',
  'card_summary',
  'rule_lookup',
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

export const TOOL_SPEC = `
可用工具（只能选一个；不要编造工具名）：
1. pending_queue           参数 {} —— 各状态卡数、各签审关待办数
2. find_drawing            参数 {"q": "图号或零件名关键词"} —— 找图纸（返回 id/图号/零件名/状态）
3. drawing_fields          参数 {"drawing_id": "uuid"} —— 该图纸全部字段（key/值/置信度/核对状态/提示）
4. card_summary            参数 {"card_id": "uuid"} 或 {"drawing_id": "uuid"} —— 工序卡状态、工序数、缺工时、阻断数、签审记录
5. rule_lookup             参数 {"code": "R05"} 或 {"keyword": "公差"} —— 工艺规则定义
`.trim();

function short(rows: unknown[]): string {
  return `${rows.length} 行`;
}

export async function runTool(
  db: SupabaseClient,
  name: string,
  args: Record<string, unknown>
): Promise<ToolResult> {
  try {
    switch (name as ToolName) {
      case 'pending_queue':
        return await pendingQueue(db);
      case 'find_drawing':
        return await findDrawing(db, String(args.q ?? ''));
      case 'drawing_fields':
        return await drawingFields(db, String(args.drawing_id ?? ''));
      case 'card_summary':
        return await cardSummary(db, {
          cardId: args.card_id ? String(args.card_id) : undefined,
          drawingId: args.drawing_id ? String(args.drawing_id) : undefined,
        });
      case 'rule_lookup':
        return await ruleLookup(db, {
          code: args.code ? String(args.code) : undefined,
          keyword: args.keyword ? String(args.keyword) : undefined,
        });
      default:
        return {
          ok: false,
          data: { error: `没有这个工具：${name}` },
          evidence: '—',
          limitations: [`工具 ${name} 不存在`],
        };
    }
  } catch (e) {
    return {
      ok: false,
      data: { error: (e as Error).message },
      evidence: '查询失败',
      limitations: [`工具 ${name} 执行失败：${(e as Error).message}`],
    };
  }
}

async function pendingQueue(db: SupabaseClient): Promise<ToolResult> {
  const { data, error } = await db.from('process_cards').select('status');
  if (error) throw new Error(error.message);
  const byStatus: Record<string, number> = {};
  for (const r of data ?? []) {
    const s = (r as { status: string }).status;
    byStatus[s] = (byStatus[s] ?? 0) + 1;
  }
  const stageMap: Record<string, string> = {
    pending_doc: '文控·图纸版本',
    pending_review: '工艺·技术可行性',
    pending_quality: '质量·关键特性与检验',
    pending_approve: '主管·发布',
  };
  const stages = Object.entries(stageMap).map(([status, label]) => ({
    status,
    label,
    count: byStatus[status] ?? 0,
  }));
  return {
    ok: true,
    data: { byStatus, stages },
    evidence: `process_cards 共 ${data?.length ?? 0} 张（按 status 聚合）`,
  };
}

async function findDrawing(db: SupabaseClient, q: string): Promise<ToolResult> {
  const term = q.replace(/[%,()*]/g, ' ').trim();
  if (!term) {
    return { ok: false, data: { error: '缺少关键词' }, evidence: '—', limitations: ['没有给关键词'] };
  }
  const { data, error } = await db
    .from('drawings')
    .select('id, drawing_no, part_name, status, drawing_version')
    .or(`drawing_no.ilike.%${term}%,part_name.ilike.%${term}%`)
    .limit(10);
  if (error) throw new Error(error.message);
  const rows = data ?? [];
  return {
    ok: true,
    data: rows,
    evidence: `drawings 模糊匹配「${term}」${short(rows)}`,
    limitations: rows.length === 0 ? ['没有匹配到图纸'] : undefined,
  };
}

async function drawingFields(db: SupabaseClient, drawingId: string): Promise<ToolResult> {
  if (!drawingId) {
    return { ok: false, data: { error: '缺少 drawing_id' }, evidence: '—', limitations: ['缺少 drawing_id'] };
  }
  const { data, error } = await db
    .from('drawing_fields')
    .select('field_key, field_label, field_value, corrected_value, value_num, unit, tol_upper, tol_lower, confidence, is_key_field, review_status, review_note')
    .eq('drawing_id', drawingId)
    .order('field_key', { ascending: true })
    .order('seq', { ascending: true });
  if (error) throw new Error(error.message);
  const rows = (data ?? []).map((r) => ({
    key: r.field_key,
    label: r.field_label,
    value: r.corrected_value ?? r.field_value,
    unit: r.unit,
    tol: r.tol_upper === null && r.tol_lower === null ? null : `${r.tol_upper ?? '?'}/${r.tol_lower ?? '?'}`,
    conf: r.confidence,
    key_field: r.is_key_field,
    review: r.review_status,
    note: r.review_note,
  }));
  const pending = rows.filter((r) => r.review === 'pending').length;
  return {
    ok: true,
    data: rows,
    evidence: `drawing_fields：${rows.length} 行（其中待核对 ${pending}）`,
    limitations: pending > 0 ? [`还有 ${pending} 个字段未核对，结论可能变`] : undefined,
  };
}

async function cardSummary(
  db: SupabaseClient,
  ids: { cardId?: string; drawingId?: string }
): Promise<ToolResult> {
  if (!ids.cardId && !ids.drawingId) {
    return { ok: false, data: { error: '需要 card_id 或 drawing_id' }, evidence: '—' };
  }
  let q = db
    .from('process_cards')
    .select('id, card_no, card_version, status, blocked_count, warn_count, locked_at, signoff_scheme');
  q = ids.cardId ? q.eq('id', ids.cardId) : q.eq('drawing_id', ids.drawingId!);
  const { data: cards, error } = await q.limit(5);
  if (error) throw new Error(error.message);
  if (!cards?.length) {
    return { ok: true, data: [], evidence: 'process_cards 无匹配', limitations: ['这张图纸还没有工序卡'] };
  }

  const out = [];
  for (const c of cards) {
    const card = c as Record<string, unknown>;
    const { data: steps } = await db
      .from('process_steps')
      .select('step_no, step_name, unit_time_min, step_status, basis')
      .eq('card_id', card.id as string)
      .order('seq');
    const { data: signs } = await db
      .from('card_signoffs')
      .select('role, actor, action, created_at')
      .eq('card_id', card.id as string)
      .order('created_at');
    const stepRows = steps ?? [];
    out.push({
      card_no: card.card_no,
      version: card.card_version,
      status: card.status,
      scheme: card.signoff_scheme,
      steps: stepRows.length,
      steps_missing_time: stepRows.filter((s) => (s as { unit_time_min: number | null }).unit_time_min === null).length,
      steps_draft: stepRows.filter((s) => (s as { step_status: string }).step_status === 'draft').length,
      steps_no_basis: stepRows.filter((s) => {
        const b = (s as { basis: string | null }).basis;
        return b === null || String(b).trim() === '';
      }).length,
      blocked: card.blocked_count,
      warned: card.warn_count,
      locked_at: card.locked_at,
      signoffs: (signs ?? []).map((s) => `${(s as { role: string }).role}/${(s as { action: string }).action}@${(s as { actor: string }).actor}`),
    });
  }
  return {
    ok: true,
    data: out,
    evidence: `process_cards ${cards.length} 张 + process_steps/card_signoffs`,
  };
}

async function ruleLookup(
  db: SupabaseClient,
  q: { code?: string; keyword?: string }
): Promise<ToolResult> {
  // 表里没有 description 列：规则正文在 message / assertion / hint 里
  let query = db
    .from('process_rules')
    .select('rule_code, name, category, severity, message, hint, condition, assertion, source, is_active');
  if (q.code) query = query.ilike('rule_code', `%${q.code}%`);
  else if (q.keyword) query = query.or(`name.ilike.%${q.keyword}%,message.ilike.%${q.keyword}%,category.ilike.%${q.keyword}%`);
  else {
    return { ok: false, data: { error: '需要 code 或 keyword' }, evidence: '—' };
  }
  const { data, error } = await query.limit(10);
  if (error) throw new Error(error.message);
  const rows = data ?? [];
  return {
    ok: true,
    data: rows,
    evidence: `process_rules ${short(rows)}`,
    limitations: rows.length === 0 ? ['没有匹配到规则'] : undefined,
  };
}
