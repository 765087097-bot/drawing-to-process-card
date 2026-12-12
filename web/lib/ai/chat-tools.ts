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
  'step_gaps',
  'rule_lookup',
  'usage_summary',
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

const TOOL_LINES: Record<ToolName, string> = {
  pending_queue: 'pending_queue           参数 {} —— 各状态卡数、各签审关待办数',
  find_drawing: 'find_drawing            参数 {"q": "图号或零件名关键词"} —— 找图纸（返回 id/图号/零件名/状态）',
  drawing_fields: 'drawing_fields          参数 {"drawing_id": "uuid"} —— 该图纸全部字段（值/公差/置信度/核对状态）',
  card_summary: 'card_summary            参数 {"card_id": "uuid"} 或 {"drawing_id": "uuid"} —— 卡状态、工序数、缺工时、阻断数、签审记录',
  step_gaps: 'step_gaps               参数 {"limit": 20} —— 缺单件工时或缺依据的工序清单（按卡聚合）',
  rule_lookup: 'rule_lookup             参数 {"code": "R05"} 或 {"keyword": "公差"} —— 工艺规则原文',
  usage_summary: 'usage_summary           参数 {"days": 7} —— ai_logs 的调用次数/token/成本汇总',
};

/** 通用工具说明（技能未指定时用） */
export const TOOL_SPEC = `可用工具（只能选一个；不要编造工具名）：\n${TOOL_NAMES.map((n) => TOOL_LINES[n]).join('\n')}`;

/**
 * 按技能裁剪工具清单。
 * 为什么裁剪：工具越少，模型越难跑偏；"签审积压"技能只给 pending_queue，
 * 它就不可能去翻字段里不存在的尺寸。
 */
export function toolSpecFor(tools: readonly ToolName[]): string {
  const picked = tools.filter((t) => TOOL_LINES[t]);
  return `可用工具（只能选一个；不在列表里的一律不可用，不要编造工具名）：\n${picked
    .map((n) => TOOL_LINES[n])
    .join('\n')}`;
}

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
      case 'step_gaps':
        return await stepGaps(db, Number(args.limit ?? 20) || 20);
      case 'rule_lookup':
        return await ruleLookup(db, {
          code: args.code ? String(args.code) : undefined,
          keyword: args.keyword ? String(args.keyword) : undefined,
        });
      case 'usage_summary':
        return await usageSummary(db, Number(args.days ?? 7) || 7);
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

/**
 * 缺项体检：按卡聚合"缺单件工时 / 缺依据"的工序。
 * 为什么不直接返回全表：模型会被 700 多道工序淹掉，容易编造汇总数字。
 * 这里只给 Top N 张卡 + 每张卡的缺项计数，模型能明确说"某卡缺 3 道工时"。
 */
async function stepGaps(db: SupabaseClient, limit: number): Promise<ToolResult> {
  const { data: steps, error } = await db
    .from('process_steps')
    .select('card_id, step_no, step_name, unit_time_min, basis, step_status, needs_confirm')
    .order('card_id')
    .limit(5000);
  if (error) throw new Error(error.message);
  const all = steps ?? [];

  const gaps = new Map<string, { missing_time: string[]; no_basis: string[]; needs_confirm: number }>();
  for (const s of all) {
    const row = s as {
      card_id: string;
      step_no: string | number;
      step_name: string;
      unit_time_min: number | null;
      basis: string | null;
      needs_confirm: boolean | null;
    };
    const missTime = row.unit_time_min === null;
    const noBasis = row.basis === null || String(row.basis).trim() === '';
    if (!missTime && !noBasis && !row.needs_confirm) continue;
    const g = gaps.get(row.card_id) ?? { missing_time: [], no_basis: [], needs_confirm: 0 };
    if (missTime) g.missing_time.push(`${row.step_no} ${row.step_name}`);
    if (noBasis) g.no_basis.push(`${row.step_no} ${row.step_name}`);
    if (row.needs_confirm) g.needs_confirm += 1;
    gaps.set(row.card_id, g);
  }

  const ids = Array.from(gaps.keys()).slice(0, Math.min(Math.max(limit, 1), 50));
  if (ids.length === 0) {
    return {
      ok: true,
      data: [],
      evidence: `process_steps 共 ${all.length} 道，未发现缺工时或缺依据`,
    };
  }

  const { data: cards, error: e2 } = await db
    .from('process_cards')
    .select('id, card_no, status, blocked_count')
    .in('id', ids);
  if (e2) throw new Error(e2.message);
  const cardMap = new Map((cards ?? []).map((c) => [(c as { id: string }).id, c as Record<string, unknown>]));

  const out = ids.map((id) => {
    const g = gaps.get(id)!;
    const c = cardMap.get(id) ?? {};
    return {
      card_no: c.card_no ?? null,
      status: c.status ?? null,
      blocked: c.blocked_count ?? null,
      missing_time_count: g.missing_time.length,
      no_basis_count: g.no_basis.length,
      needs_confirm: g.needs_confirm,
      missing_time_steps: g.missing_time.slice(0, 8),
      no_basis_steps: g.no_basis.slice(0, 8),
    };
  });
  out.sort((a, b) => b.missing_time_count + b.no_basis_count - (a.missing_time_count + a.no_basis_count));

  return {
    ok: true,
    data: out,
    evidence: `process_steps ${all.length} 道 → 有缺项的卡 ${gaps.size} 张（返回前 ${out.length} 张）+ process_cards`,
  };
}

/** 用量与成本：只读 ai_logs，不做任何估算 */
async function usageSummary(db: SupabaseClient, days: number): Promise<ToolResult> {
  const d = Math.min(Math.max(days, 1), 90);
  const since = new Date(Date.now() - d * 24 * 3600 * 1000).toISOString();
  const { data, error } = await db
    .from('ai_logs')
    .select('task, model, status, prompt_tokens, completion_tokens, cost_usd, created_at')
    .gte('created_at', since)
    .limit(5000);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as {
    task: string;
    model: string | null;
    status: string;
    prompt_tokens: number | null;
    completion_tokens: number | null;
    cost_usd: number | string | null;
  }[];

  const byTask = new Map<string, { calls: number; prompt: number; completion: number; cost: number; errors: number }>();
  let totalCost = 0;
  for (const r of rows) {
    const t = byTask.get(r.task) ?? { calls: 0, prompt: 0, completion: 0, cost: 0, errors: 0 };
    t.calls += 1;
    t.prompt += r.prompt_tokens ?? 0;
    t.completion += r.completion_tokens ?? 0;
    t.cost += Number(r.cost_usd ?? 0);
    if (r.status !== 'success') t.errors += 1;
    byTask.set(r.task, t);
    totalCost += Number(r.cost_usd ?? 0);
  }
  const tasks = Array.from(byTask.entries())
    .map(([task, v]) => ({ task, ...v, cost: Math.round(v.cost * 1e6) / 1e6 }))
    .sort((a, b) => b.calls - a.calls);

  return {
    ok: true,
    data: {
      days: d,
      since,
      calls: rows.length,
      prompt_tokens: tasks.reduce((s, t) => s + t.prompt, 0),
      completion_tokens: tasks.reduce((s, t) => s + t.completion, 0),
      cost_usd: Math.round(totalCost * 1e6) / 1e6,
      by_task: tasks,
    },
    evidence: `ai_logs 近 ${d} 天 ${rows.length} 行（按 task 聚合）`,
    limitations: rows.length === 0 ? ['这段时间还没有调用记录'] : undefined,
  };
}
