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

export async function runTool(
  db: SupabaseClient,
  name: string,
  args: Record<string, unknown>
): Promise<ToolResult> {
  const base = { tool: name, args, ok: true, rows: 0, data: null as unknown, note: '数据已脱敏：无图号明文、无字段原值' };

  if (name === 'ledger_overview') {
    const [fields, steps, edits, cards, cardsRule] = await Promise.all([
      db.from('drawing_fields').select('field_key, review_status').limit(20000),
      db.from('process_steps').select('step_status, modified_by, needs_confirm').limit(20000),
      db.from('step_edits').select('step_id, field').limit(20000),
      db.from('process_cards').select('status, rule_check').limit(5000),
      db.from('process_cards').select('rule_check').limit(5000),
    ]);
    const f = (fields.data ?? []) as { review_status: string }[];
    const s = (steps.data ?? []) as { step_status: string; modified_by: string | null; needs_confirm: boolean }[];
    const reviewed = f.filter((x) => x.review_status === 'confirmed' || x.review_status === 'corrected').length;
    const corrected = f.filter((x) => x.review_status === 'corrected').length;
    const confirmedSteps = s.filter((x) => x.step_status !== 'draft').length;

    let skipTotal = 0;
    let skipAcked = 0;
    let templateAcked = 0;
    const cardStatus: Record<string, number> = {};
    for (const c of (cards.data ?? []) as { status: string; rule_check: unknown }[]) {
      cardStatus[c.status] = (cardStatus[c.status] ?? 0) + 1;
    }
    for (const c of (cardsRule.data ?? []) as { rule_check: { items?: { ruleCode: string; status: string; detail?: string }[]; acks?: { code: string; detail: string; reason?: string }[] } | null }[]) {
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
    return {
      ...base,
      rows: 1,
      ok: true,
      data: {
        字段: { 已复核: reviewed, 被改过: corrected, 改错率: reviewed ? +(corrected / reviewed).toFixed(4) : null },
        工序: { 总数: s.length, 已确认或已改: confirmedSteps, 无依据的: s.filter((x) => x.needs_confirm).length },
        step_edits: edits.error
          ? { 可用: false, 原因: 'step_edits 表不存在（未执行 005 补丁）' }
          : { 可用: true, 修改条数: (edits.data ?? []).length, 涉及工序数: new Set(((edits.data ?? []) as { step_id: string }[]).map((r) => r.step_id)).size },
        规则无法判定: { 总数: skipTotal, 已填理由: skipAcked, 其中模板句: templateAcked },
        卡状态: cardStatus,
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
        说明: '仅含最近 500 条修正；样本里没有原值，只有变化方向',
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
        说明: '仅含最近 500 条修改；无原值',
      },
    };
  }

  if (name === 'rule_skips') {
    const { data, error } = await db.from('process_cards').select('card_no, status, rule_check').limit(5000);
    if (error) return { ...base, ok: false, data: { error: error.message } };
    const per: Record<string, { 总数: number; 已确认: number; 模板句: number }> = {};
    for (const c of (data ?? []) as { rule_check: { items?: { ruleCode: string; status: string; detail?: string }[]; acks?: { code: string; detail: string; reason?: string }[] } | null }[]) {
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
    return { ...base, rows: Object.keys(per).length, data: per };
  }

  return { ...base, ok: false, data: { error: `未知工具：${name}`, 可用工具: TOOL_SCHEMA.map((t) => t.name) } };
}
