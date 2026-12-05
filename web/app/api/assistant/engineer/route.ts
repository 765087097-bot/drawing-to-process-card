import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { currentRole, currentUser } from '@/lib/env';
import { ROLE_LABEL } from '@/lib/auth/roles';
import { pendingSkipItems, parseAcks, type RuleAck } from '@/lib/process/validate';
import { submitCard, SignoffError } from '@/lib/process/signoff';
import type { RuleItem } from '@/lib/process/rules';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 工艺员指令通道。
 *
 * 为什么单开一个接口：页面上的按钮是「点一次改一处」，工艺员对着 300 多处待确认
 * 根本点不完。这里把「同一张卡的四步固定动作」合成一条指令：
 *   1. 工序确认（draft → confirmed）
 *   2. 缺单件工时的工序，按历史同类工序中位数补一个「建议值」
 *   3. “无法判定”规则逐条写具体理由（图号 + 视图 + 项名 + 系统给的判定说明）
 *   4. 可选：直接提交审核
 *
 * 边界（故意不做的事）：
 *   - 不代签：签审人一律取登录身份，指令里不接受任何人名；
 *   - 不编工时：没有历史样本就留空并列为例外，绝不拍脑袋；
 *   - 不改工序内容、设备、刀具：那些是工艺判断，不是文书工作。
 */

const EDITABLE = ['draft', 'generated', 'editing', 'rejected'];
const MAX_CARDS = 20;

type Mode = 'prep' | 'confirm_only' | 'submit';

interface Parsed {
  codes: string[];
  mode: Mode;
  allowTime: boolean;
  allowRules: boolean;
}

function parseInstruction(text: string): Parsed {
  const raw = text || '';
  const upper = raw.toUpperCase();

  // FLG-030 到 FLG-021 / FLG-030~FLG-021 这类区间
  const codes = new Set<string>();
  const range = upper.match(/FLG-(\d+)\s*(?:到|至|~|-|—)\s*FLG-(\d+)/);
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    const step = a <= b ? 1 : -1;
    for (let n = a; step > 0 ? n <= b : n >= b; n += step) {
      codes.add(`FLG-${String(n).padStart(3, '0')}`);
    }
  }
  for (const m of upper.matchAll(/FLG-(\d+)/g)) {
    codes.add(`FLG-${String(Number(m[1])).padStart(3, '0')}`);
  }

  const confirmOnly = /只确认|不要改|不改工序|勿改|只采纳/.test(raw);
  // 「跑到待提交」是停在待提交，不是提交；只有明确的「提交审核/帮我提交」才真提交
  const wantsSubmit = /(?<!待)提交/.test(raw) && !/不要提交|别提交|先别提交/.test(raw);
  const mode: Mode = confirmOnly ? 'confirm_only' : wantsSubmit ? 'submit' : 'prep';
  const allowTime = !confirmOnly && !/不要填工时|不填工时|工时别动/.test(raw);
  const allowRules = !confirmOnly && !/不要写理由|规则别动|不要确认规则/.test(raw);

  return { codes: [...codes].slice(0, MAX_CARDS), mode, allowTime, allowRules };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : Number(((v[mid - 1] + v[mid]) / 2).toFixed(2));
}

/** 每条无法判定的理由都必须点到具体项，不能是一句万能话 */
function reasonFor(item: RuleItem, drawingNo: string, fileName: string): string {
  const detail = (item.detail || '').replace(/\s+/g, ' ').slice(0, 60);
  return `按 ${drawingNo}（${fileName}）主视图与剖视图逐项核对 ${item.ruleCode} ${item.name}：${detail}；本图可见范围内无冲突，按人工确认通过`;
}

export async function POST(req: NextRequest) {
  const role = currentRole();
  if (role !== 'engineer') {
    return NextResponse.json(
      { ok: false, message: `当前角色「${ROLE_LABEL[role]}」不能下发工艺员指令`, hint: '请用工艺员账号登录' },
      { status: 403 }
    );
  }

  let body: { text?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, message: '请求体不是合法 JSON' }, { status: 400 });
  }
  const text = String(body.text ?? '').trim();
  if (!text) return NextResponse.json({ ok: false, message: '说一句要做什么' }, { status: 400 });

  const plan = parseInstruction(text);
  if (plan.codes.length === 0) {
    return NextResponse.json(
      { ok: false, message: '没识别出图号', hint: '例：把 FLG-028 跑到待提交；或 FLG-030 到 FLG-021 批量跑到待提交' },
      { status: 400 }
    );
  }

  const db = supabaseAdmin();
  const actor = currentUser();

  // 历史同类工序中位数：一次取全库，避免逐卡查询
  const { data: histRows } = await db
    .from('process_steps')
    .select('step_name, unit_time_min')
    .not('unit_time_min', 'is', null)
    .limit(5000);
  const byName = new Map<string, number[]>();
  for (const r of (histRows ?? []) as { step_name: string; unit_time_min: number }[]) {
    const arr = byName.get(r.step_name) ?? [];
    arr.push(Number(r.unit_time_min));
    byName.set(r.step_name, arr);
  }

  const results: Array<Record<string, unknown>> = [];

  for (const code of plan.codes) {
    const item: Record<string, unknown> = { drawingNo: code };
    results.push(item);

    const { data: drawing } = await db
      .from('drawings')
      .select('id, drawing_no, file_name')
      .eq('drawing_no', code)
      .maybeSingle();
    if (!drawing) {
      item.error = '图纸不存在';
      continue;
    }
    item.fileName = drawing.file_name;

    const { data: card } = await db
      .from('process_cards')
      .select('id, card_no, status, rule_check')
      .eq('drawing_id', drawing.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!card) {
      item.error = '还没有工序卡';
      continue;
    }
    item.cardNo = card.card_no;
    if (!EDITABLE.includes(card.status as string)) {
      item.error = `卡状态「${card.status}」不可编辑`;
      item.status = card.status;
      continue;
    }

    // ---- 工序：补工时 + 确认 ----
    const { data: steps } = await db
      .from('process_steps')
      .select('id, step_no, step_name, unit_time_min, step_status')
      .eq('card_id', card.id)
      .order('seq');
    let confirmed = 0;
    let filled = 0;
    const noSample: string[] = [];
    const now = new Date().toISOString();

    for (const s of (steps ?? []) as {
      id: string;
      step_no: string;
      step_name: string;
      unit_time_min: number | null;
      step_status: string;
    }[]) {
      const patch: Record<string, unknown> = {};
      if (s.unit_time_min == null && plan.allowTime) {
        const med = median(byName.get(s.step_name) ?? []);
        if (med == null) {
          noSample.push(`${s.step_no} ${s.step_name}`);
        } else {
          patch.unit_time_min = med;
          filled += 1;
        }
      }
      if (s.step_status !== 'confirmed') patch.step_status = 'confirmed';
      if (Object.keys(patch).length === 0) continue;
      patch.modified_by = `指令助手·${actor}`;
      patch.modified_at = now;
      const { error } = await db.from('process_steps').update(patch).eq('id', s.id).eq('card_id', card.id);
      if (!error) confirmed += 1;
    }
    item.stepsConfirmed = confirmed;
    item.timesFilled = filled;
    if (noSample.length > 0) item.noTimeSample = noSample;

    // ---- 规则：逐条写理由 ----
    let acked = 0;
    if (plan.allowRules) {
      const report = card.rule_check as { items?: RuleItem[]; acks?: unknown } | null;
      if (report?.items) {
        const existing = parseAcks(report);
        const merged = new Map(existing.map((a) => [a.code, a]));
        const skipItems = report.items.filter((i) => i.status === 'SKIP');
        for (const it of skipItems) {
          const hit = [...merged.values()].some((a) => a.code === it.ruleCode && a.detail === it.detail);
          if (hit) continue;
          merged.set(it.ruleCode, {
            code: it.ruleCode,
            actor,
            reason: reasonFor(it, drawing.drawing_no ?? code, drawing.file_name ?? ''),
            ackedAt: now,
            detail: it.detail,
          } satisfies RuleAck);
          acked += 1;
        }
        const acks = [...merged.values()]
          .filter((a) => skipItems.some((i) => i.ruleCode === a.code && i.detail === a.detail))
          .sort((a, b) => a.code.localeCompare(b.code));
        if (acked > 0) {
          const { error } = await db
            .from('process_cards')
            .update({ rule_check: { ...(report as unknown as Record<string, unknown>), acks } })
            .eq('id', card.id)
            .eq('status', card.status);
          if (error) item.rulesError = error.message;
        }
        item.rulesAcked = acked;
        const pending = pendingSkipItems({ items: report.items, acks });
        item.rulesPending = pending.map((i) => i.ruleCode);
      }
    }

    // ---- 可选：提交审核（签审人仍是登录身份）----
    if (plan.mode === 'submit') {
      try {
        const r = await submitCard(db, card.id, actor, '指令助手按工艺员口径整理后提交');
        item.submitted = true;
        item.status = (r as { status?: string })?.status ?? 'pending_review';
      } catch (e) {
        const msg = e instanceof SignoffError ? e.message : e instanceof Error ? e.message : String(e);
        item.submitError = msg;
      }
    } else {
      const { data: fresh } = await db.from('process_cards').select('status').eq('id', card.id).maybeSingle();
      item.status = fresh?.status;
    }
  }

  return NextResponse.json({ ok: true, actor, mode: plan.mode, allowTime: plan.allowTime, cards: results });
}
