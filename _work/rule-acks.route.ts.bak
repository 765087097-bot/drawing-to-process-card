import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { currentUser } from '@/lib/env';
import { pendingSkipItems, parseAcks, type RuleAck } from '@/lib/process/validate';
import type { RuleItem } from '@/lib/process/rules';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 人工确认“无法判定”的规则项。
 *
 * 为什么单独开接口而不是混进签审：签审是对工序内容的负责，
 * 这里是对“系统没能验证的部分”负责。两件事都必须有具体人、具体理由，
 * 混在一起会让签审人误以为规则都过了。
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EDITABLE = ['draft', 'generated', 'editing', 'rejected'];

function fail(status: number, message: string, hint?: string) {
  return NextResponse.json({ ok: false, message, hint }, { status });
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  if (!UUID.test(params.id)) return fail(400, '工序卡 id 不合法');

  let body: { codes?: unknown; actor?: unknown; reason?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail(400, '请求体不是合法 JSON');
  }

  const codes = Array.isArray(body.codes)
    ? [...new Set(body.codes.map((c) => String(c).trim()).filter(Boolean))]
    : [];
  if (codes.length === 0) return fail(400, '请选择要确认的规则项');
  const reason = String(body.reason ?? '').trim();
  if (reason.length < 4) {
    return fail(400, '确认理由至少 4 个字', '写清为什么可以接受，例如“图上无孔系标注，已按视图人工核对”');
  }
  const actor = String(body.actor ?? '').trim() || currentUser();

  const db = supabaseAdmin();
  const { data: card, error: cErr } = await db
    .from('process_cards')
    .select('id, status, rule_check')
    .eq('id', params.id)
    .maybeSingle();
  if (cErr) return fail(500, `读取工序卡失败：${cErr.message}`);
  if (!card) return fail(404, '工序卡不存在');
  if (!EDITABLE.includes(card.status as string)) {
    return fail(409, `卡片状态「${card.status}」不可再修改确认记录（提交后只能驳回，锁定后只能改版）`);
  }

  const report = card.rule_check as
    | { items?: RuleItem[]; acks?: unknown }
    | null;
  if (!report || !Array.isArray(report.items)) {
    return fail(409, '还没有规则校验结果，请先运行一次校验再确认');
  }

  const skipByCode = new Map(
    report.items.filter((i) => i.status === 'SKIP').map((i) => [i.ruleCode, i])
  );
  const invalid = codes.filter((c) => !skipByCode.has(c));
  if (invalid.length > 0) {
    return fail(
      400,
      `以下规则当前不是“无法判定”，不能按无法判定确认：${invalid.join('、')}`,
      '只能是当前校验结果里状态为 SKIP 的规则项'
    );
  }

  const now = new Date().toISOString();
  const existing = parseAcks(report);
  const merged = new Map(existing.map((a) => [a.code, a]));
  for (const code of codes) {
    const item = skipByCode.get(code)!;
    merged.set(code, {
      code,
      actor,
      reason,
      ackedAt: now,
      detail: item.detail,
    } satisfies RuleAck);
  }

  // 只保留当前仍为 SKIP 的项，避免历史确认无限堆积
  const acks = [...merged.values()].filter((a) => skipByCode.has(a.code)).sort((a, b) =>
    a.code.localeCompare(b.code)
  );

  const { data: updated, error: uErr } = await db
    .from('process_cards')
    .update({ rule_check: { ...(report as unknown as Record<string, unknown>), acks } })
    .eq('id', params.id)
    .eq('status', card.status)
    .select('id');
  if (uErr) return fail(500, `写入确认记录失败：${uErr.message}`);
  if (!updated || updated.length === 0) return fail(409, '卡片状态已变化，请刷新页面后重试');

  const pending = pendingSkipItems({ items: report.items, acks }).map((i) => i.ruleCode);
  return NextResponse.json({ ok: true, actor, acks, pending });
}
