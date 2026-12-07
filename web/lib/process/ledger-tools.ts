import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * 台账分析器可用的只读工具。
 *
 * 三条硬约束，都是为了让“能查到”不等于“能泄密”：
 *   1. 只读：这里只有 select，没有 update/insert，harness 再怎么要求也改不了库。
 *   2. 脱敏：图号只给 sha256 前 8 位，字段值只给“类型 + 变化方向”，不给原文。
 *      —— 模型要知道“尺寸普遍改小”，不需要知道“35 改成 34.6”。
 *   3. 有样本门槛：结论必须带样本量，<5 条的规律会由模型按 prompt 要求降级为“样本不足”。
 */

export interface ToolResult {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  rows: number;
  data: unknown;
  note?: string;
}

export const TOOL_SCHEMA = [
  {
    name: 'ledger_overview',
    args: {},
    desc: '台账总览：字段复核/改过数、工序确认数、step_edits 覆盖、规则无法判定与确认数、卡状态分布',
  },
  {
    name: 'field_corrections',
    args: { field_key: '可选，按字段过滤，如 dimension', limit: '可选，1-50，默认 12' },
    desc: '字段修正明细（脱敏）：每个字段被改几次 + 若干样本的“变化方向”',
  },
  {
    name: 'step_edits',
    args: { field: '可选，如 unit_time_min', limit: '可选，1-50，默认 12' },
    desc: '工序修改明细（脱敏）：哪类工序字段被改几次 + 变化方向；step_edits 表不存在时如实返回不可用',
  },
  {
    name: 'rule_skips',
    args: {},
    desc: '规则“无法判定”分布：每条规则多少项、确认了多少、其中多少是模板化理由',
  },
];

const hashNo = (s: string | null | undefined): string => {
  if (!s) return '图纸#未编号';
  return `图纸#${crypto.createHash('sha256').update(s).digest('hex').slice(0, 8)}`;
};

/** 只描述“怎么变的”，不回传原值 */
export function describeDelta(oldV: string | null, newV: string | null): string {
  const o = (oldV ?? '').trim();
  const n = (newV ?? '').trim();
  if (!o && n) return '空 → 有值';
  if (o && !n) return '有值 → 清空';
  if (o === n) return '值未变（仅复核标记变化）';
  const on = Number(o);
  const nn = Number(n);
  if (Number.isFinite(on) && Number.isFinite(nn) && o !== '' && n !== '') {
    if (on === 0) return '由 0 改为非 0';
    const pct = ((nn - on) / Math.abs(on)) * 100;
    const dir = pct > 0 ? '上调' : '下调';
    return `数值${dir} ${Math.abs(pct).toFixed(0)}%（未附原值）`;
  }
  return `文本改写（${o.length} 字 → ${n.length} 字，未附原文）`;
}

/**
 * 分页取全量。Supabase 单次请求最多返回 1000 行（PostgREST max-rows），
 * 直接 .limit(20000) 会**静默截断到 1000**，导致“已复核 1415 条”被读成 1000 条。
 * 这里按 1000 一页取，取满 cap 仍未取完就把 truncated 标出来，绝不假装是全量。
 */
async function fetchAll<T>(
  db: SupabaseClient,
  table: string,
  select: string,
  cap = 8000
): Promise<{ rows: T[]; truncated: boolean; error?: string }> {
  const page = 1000;
  const rows: T[] = [];
  for (let from = 0; from < cap; from += page) {
    const { data, error } = await db.from(table).select(select).range(from, from + page - 1);
    if (error) return { rows, truncated: false, error: error.message };
    const batch = (data ?? []) as T[];
    rows.push(...batch);
    if (batch.length < page) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

/** 精确计数：用 count:'exact' + head:true，不受单页 1000 行上限影响 */
async function countExact(
  db: SupabaseClient,
  table: string,
  filter?: { col: string; op: 'eq' | 'neq' | 'in'; value: string | string[] | boolean }
): Promise<number | null> {
  let q = db.from(table).select('*', { count: 'exact', head: true });
  if (filter) {
    if (filter.op === 'eq') q = q.eq(filter.col, filter.value as never);
    else if (filter.op === 'neq') q = q.neq(filter.col, filter.value as never);
    else q = q.in(filter.col, filter.value as string[]);
  }
  const { count, error } = await q;
  return error ? null : count ?? null;
}

export async function runTool(
  db: SupabaseClient,
  name: string,
  args: Record<string, unknown>
): Promise<ToolResult> {
  const base = { tool: name, args, ok: true, rows: 0, data: null as unknown, note: '数据已脱敏：无图号明文、无字段原值' };

  if (name === 'ledger_overview') {
    const [fieldsTotal, fieldsReviewed, fieldsCorrected, stepsTotal, stepsDone, stepsNoBasis, edits, cards, cardsRule] =
      await Promise.all([
        countExact(db, 'drawing_fields'),
        countExact(db, 'drawing_fields', { col: 'review_status', op: 'in', value: ['confirmed', 'corrected'] }),
        countExact(db, 'drawing_fields', { col: 'review_status', op: 'eq', value: 'corrected' }),
        countExact(db, 'process_steps'),
        countExact(db, 'process_steps', { col: 'step_status', op: 'neq', value: 'draft' }),
        countExact(db, 'process_steps', { col: 'needs_confirm', op: 'eq', value: true }),
        fetchAll<{ step_id: string; field: string }>(db, 'step_edits', 'step_id, field'),
        fetchAll<{ status: string }>(db, 'process_cards', 'status'),
        fetchAll<{ rule_check: unknown }>(db, 'process_cards', 'rule_check'),
      ]);

    const reviewed = fieldsReviewed ?? 0;
    const corrected = fieldsCorrected ?? 0;

    let skipTotal = 0;
    let skipAcked = 0;
    let templateAcked = 0;
    const cardStatus: Record<string, number> = {};
    for (const c of cards.rows) {
      cardStatus[c.status] = (cardStatus[c.status] ?? 0) + 1;
    }
    for (const c of cardsRule.rows as { rule_check: { items?: { ruleCode: string; status: string; detail?: string }[]; acks?: { code: string; detail: string; reason?: string }[] } | null }[]) {
      const items = (c.rule_check?.items ?? []).filter((i) => i.status === 'SKIP');
      const acks = c.rule_check?.acks ?? [];
      for (const it of items) {
        skipTotal += 1;
        const ack = acks.find((a) => a.code === it.ruleCode && a.detail === (it.detail ?? ''));
        if (ack) {
          skipAcked += 1;
          if ((ack.reason ?? '').includes('本图可见范围内无冲突')) templateAcked += 1;
        }
      }
    }
    const truncated: string[] = [];
    if (edits.truncated) truncated.push('step_edits');
    if (cards.truncated) truncated.push('process_cards.status');
    if (cardsRule.truncated) truncated.push('process_cards.rule_check');
    return {
      ...base,
      rows: 1,
      ok: true,
      data: {
        字段: {
          总数: fieldsTotal,
          已复核: reviewed,
          被改过: corrected,
          改错率: reviewed ? +(corrected / reviewed).toFixed(4) : null,
          口径: '改错率 = 被改过 / 已复核；分母是已复核字段数，不是全部字段',
        },
        工序: { 总数: stepsTotal, 已确认或已改: stepsDone, 无依据的: stepsNoBasis },
        step_edits: edits.error
          ? { 可用: false, 原因: 'step_edits 表不存在（未执行 005 补丁）' }
          : {
              可用: true,
              修改条数: edits.rows.length,
              涉及工序数: new Set(edits.rows.map((r) => r.step_id)).size,
              按字段: [...edits.rows.reduce((m, r) => m.set(r.field, (m.get(r.field) ?? 0) + 1), new Map<string, number>()).entries()]
                .sort((a, b) => b[1] - a[1])
                .map(([k, v]) => ({ field: k, 次数: v })),
            },
        规则无法判定: { 总数: skipTotal, 已填理由: skipAcked, 其中模板句: templateAcked },
        卡状态: cardStatus,
        截断说明: truncated.length ? `以下统计触到取数上限，不是全量：${truncated.join('、')}` : '无截断，计数均为全量（count exact）',
      },
    };
  }


  if (name === 'field_corrections') {
    const limit = Math.min(Math.max(Number(args.limit ?? 12) || 12, 1), 50);
    const key = typeof args.field_key === 'string' && args.field_key ? args.field_key : null;
    let q = db
      .from('drawing_fields')
      .select('field_key, field_value, corrected_value, drawing_id, review_status')
      .eq('review_status', 'corrected')
      .order('reviewed_at', { ascending: false })
      .limit(500);
    if (key) q = q.eq('field_key', key);
    const { data, error } = await q;
    if (error) return { ...base, ok: false, data: { error: error.message } };

    const rows = (data ?? []) as { field_key: string; field_value: string | null; corrected_value: string | null; drawing_id: string }[];
    const drawings = rows.length
      ? ((await db.from('drawings').select('id, drawing_no').in('id', [...new Set(rows.map((r) => r.drawing_id))])).data ?? []) as { id: string; drawing_no: string | null }[]
      : [];
    const dmap = new Map(drawings.map((d) => [d.id, d.drawing_no]));

    const byKey = new Map<string, number>();
    for (const r of rows) byKey.set(r.field_key, (byKey.get(r.field_key) ?? 0) + 1);

    return {
      ...base,
      rows: rows.length,
      data: {
        按字段计数: [...byKey.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ field_key: k, 次数: v })),
        样本: rows.slice(0, limit).map((r) => ({
          图纸: hashNo(dmap.get(r.drawing_id)),
          field_key: r.field_key,
          变化: describeDelta(r.field_value, r.corrected_value),
        })),
        说明: rows.length >= 500 ? '取到 500 条上限，实际可能更多；样本里没有原值，只有变化方向' : '已取全部符合条件记录；样本里没有原值，只有变化方向',
      },
    };
  }

  if (name === 'step_edits') {
    const limit = Math.min(Math.max(Number(args.limit ?? 12) || 12, 1), 50);
    const field = typeof args.field === 'string' && args.field ? args.field : null;
    let q = db
      .from('step_edits')
      .select('card_id, step_id, field, old_value, new_value, created_at')
      .order('created_at', { ascending: false })
      .limit(500);
    if (field) q = q.eq('field', field);
    const { data, error } = await q;
    if (error) {
      return { ...base, ok: false, data: { 可用: false, 原因: error.message, 提示: 'step_edits 表未建，工序修改无法追溯，建议执行 db/005_patch_step_edits.sql' } };
    }
    const rows = (data ?? []) as { card_id: string; step_id: string; field: string; old_value: string | null; new_value: string | null }[];
    const byField = new Map<string, number>();
    for (const r of rows) byField.set(r.field, (byField.get(r.field) ?? 0) + 1);
    return {
      ...base,
      rows: rows.length,
      data: {
        按字段计数: [...byField.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ field: k, 次数: v })),
        样本: rows.slice(0, limit).map((r) => ({
          工序: `工序#${crypto.createHash('sha256').update(r.step_id).digest('hex').slice(0, 6)}`,
          field: r.field,
          变化: describeDelta(r.old_value, r.new_value),
        })),
        说明: rows.length >= 500 ? '取到 500 条上限，实际可能更多；无原值' : '已取全部修改记录；无原值',
      },
    };
  }

  if (name === 'rule_skips') {
    const cardsAll = await fetchAll<{ rule_check: { items?: { ruleCode: string; status: string; detail?: string }[]; acks?: { code: string; detail: string; reason?: string }[] } | null }>(
      db,
      'process_cards',
      'rule_check'
    );
    if (cardsAll.error) return { ...base, ok: false, data: { error: cardsAll.error } };
    const per: Record<string, { 总数: number; 已确认: number; 模板句: number }> = {};
    for (const c of cardsAll.rows) {
      for (const it of (c.rule_check?.items ?? []).filter((i) => i.status === 'SKIP')) {
        const p = (per[it.ruleCode] ??= { 总数: 0, 已确认: 0, 模板句: 0 });
        p.总数 += 1;
        const ack = (c.rule_check?.acks ?? []).find((a) => a.code === it.ruleCode && a.detail === (it.detail ?? ''));
        if (ack) {
          p.已确认 += 1;
          if ((ack.reason ?? '').includes('本图可见范围内无冲突')) p.模板句 += 1;
        }
      }
    }
    return { ...base, rows: Object.keys(per).length, data: per, note: cardsAll.truncated ? '卡片表触到取数上限，统计不是全量' : '按每张卡最新 rule_check 逐项统计，覆盖全部卡片' };
  }

  return { ...base, ok: false, data: { error: `未知工具：${name}`, 可用工具: TOOL_SCHEMA.map((t) => t.name) } };
}
