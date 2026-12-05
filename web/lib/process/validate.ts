import type { SupabaseClient } from '@supabase/supabase-js';
import { evaluateRules, type RuleContext, type RuleItem, type RuleStep } from './rules';

/**
 * 对一张工序卡跑 R01–R20，并把结果快照写回 process_cards.rule_check。
 *
 * 为什么要落库而不是只在页面算：签审环节必须看到"提交时校验过什么"，
 * 规则版本变了也要能追溯到当时的结论（rule_check 里带 checked_at 和每条依据）。
 */

/**
 * “无法判定”的人工确认记录。
 *
 * 为什么必须单独确认：SKIP 只代表系统缺少数据源，不代表这一项没问题。
 * 如果不确认就允许提交，卡片会带着一堆“没验证过”的规则进入签审，
 * 看上去绿灯、实际没人对那几项负责——这是最危险的信任缺口。
 *
 * 绑定 detail 而不是 checkedAt：提交时服务端会重跑规则，checkedAt 必然变化，
 * 若按时间戳判断，任何确认都会立即失效。detail 描述的是“当时缺什么数据源”，
 * 只要这条依据没变，人工确认就仍然成立；依据变化（如版本号改了）则自动失效。
 */
export interface RuleAck {
  code: string;
  actor: string;
  reason: string;
  ackedAt: string;
  detail: string;
}

export interface RuleReport {
  blocked: number;
  warned: number;
  passed: number;
  skipped: number;
  items: RuleItem[];
  checkedAt: string;
  acks: RuleAck[];
}

/** 当前仍未被有效确认的“无法判定”项 */
export function pendingSkipItems(report: {
  items: RuleItem[];
  acks?: RuleAck[];
}): RuleItem[] {
  const acks = report.acks ?? [];
  return report.items.filter(
    (it) =>
      it.status === 'SKIP' &&
      !acks.some((a) => a.code === it.ruleCode && a.detail === it.detail)
  );
}

/** 从 rule_check JSON 里解析旧的确认记录，脏数据直接丢弃 */
export function parseAcks(raw: unknown): RuleAck[] {
  if (!raw || typeof raw !== 'object') return [];
  const list = (raw as { acks?: unknown }).acks;
  if (!Array.isArray(list)) return [];
  return list.filter((a): a is RuleAck => {
    if (!a || typeof a !== 'object') return false;
    const r = a as Record<string, unknown>;
    return (
      typeof r.code === 'string' &&
      typeof r.actor === 'string' &&
      typeof r.reason === 'string' &&
      typeof r.ackedAt === 'string' &&
      typeof r.detail === 'string'
    );
  });
}

interface DbField {
  field_key: string;
  field_value: string | null;
  corrected_value: string | null;
  value_num: number | null;
  tol_upper: number | null;
  tol_lower: number | null;
  unit: string | null;
  review_status: string;
}

interface DbStep {
  step_no: string;
  step_name: string;
  step_content: string | null;
  equipment: string | null;
  inspection_item: string | null;
  inspection_method: string | null;
  first_article: boolean | null;
  unit_time_min: number | null;
  setup_time_min: number | null;
}

export async function runRuleCheck(db: SupabaseClient, cardId: string): Promise<RuleReport> {
  const { data: card, error: cErr } = await db
    .from('process_cards')
    // 带上 rule_check 是为了保留人工对“无法判定”的确认记录；
    // 规则重跑不能把人的签字悄悄抹掉。
    .select('id, drawing_id, rule_check')
    .eq('id', cardId)
    .maybeSingle();
  if (cErr) throw new Error(`读取工序卡失败：${cErr.message}`);
  if (!card) throw new Error('工序卡不存在');
  const previousAcks = parseAcks(card.rule_check);

  const { data: drawing, error: dErr } = await db
    .from('drawings')
    .select('drawing_no, drawing_version, avg_confidence, page_count')
    .eq('id', card.drawing_id)
    .maybeSingle();
  if (dErr) throw new Error(`读取图纸失败：${dErr.message}`);
  if (!drawing) throw new Error('图纸不存在');

  const { data: fieldRows, error: fErr } = await db
    .from('drawing_fields')
    .select('field_key, field_value, corrected_value, value_num, tol_upper, tol_lower, unit, review_status')
    .eq('drawing_id', card.drawing_id)
    .neq('review_status', 'pending');
  if (fErr) throw new Error(`读取字段失败：${fErr.message}`);

  const { data: stepRows, error: sErr } = await db
    .from('process_steps')
    .select(
      'step_no, step_name, step_content, equipment, inspection_item, inspection_method, first_article, unit_time_min, setup_time_min'
    )
    .eq('card_id', cardId)
    .order('seq');
  if (sErr) throw new Error(`读取工序失败：${sErr.message}`);

  const fields = new Map<string, string>();
  const dimensions: RuleContext['dimensions'] = [];
  for (const f of (fieldRows ?? []) as DbField[]) {
    if (f.review_status === 'rejected') continue;
    const value = (f.corrected_value ?? f.field_value ?? '').trim();
    if (f.field_key === 'dimension') {
      if (f.value_num === null) continue;
      dimensions.push({
        nominal: Number(f.value_num),
        tolUpper: f.tol_upper === null ? null : Number(f.tol_upper),
        tolLower: f.tol_lower === null ? null : Number(f.tol_lower),
        unit: f.unit,
      });
    } else if (value) {
      fields.set(f.field_key, value);
    }
  }

  const quantityRaw = fields.get('quantity');
  const quantityDigits = quantityRaw?.replace(/[^\d]/g, '');
  const quantity = quantityDigits ? Number(quantityDigits) : null;

  const steps = ((stepRows ?? []) as DbStep[]).map(
    (s): RuleStep => ({
      step_no: s.step_no,
      step_name: s.step_name,
      step_content: s.step_content,
      equipment: s.equipment,
      inspection_item: s.inspection_item,
      inspection_method: s.inspection_method,
      first_article: s.first_article,
      unit_time_min: s.unit_time_min === null ? null : Number(s.unit_time_min),
      setup_time_min: s.setup_time_min === null ? null : Number(s.setup_time_min),
    })
  );

  const items = evaluateRules({
    drawing: {
      drawing_no: drawing.drawing_no,
      // 以工艺员确认的字段为准：drawings.drawing_version 是识别时的原值，
      // 标题栏版本被人工修正后，这里必须用 corrected_value，否则 R01 会误报缺失。
      drawing_version: fields.get('drawing_version') ?? drawing.drawing_version,
      avg_confidence: drawing.avg_confidence === null ? null : Number(drawing.avg_confidence),
      page_count: Number(drawing.page_count),
    },
    fields,
    dimensions,
    steps,
    quantity,
  });

  // 只保留当前仍为 SKIP 的确认记录；规则已通过/阻断时，旧确认不再有意义。
  const skipCodes = new Set(items.filter((i) => i.status === 'SKIP').map((i) => i.ruleCode));
  const acks = previousAcks.filter((a) => skipCodes.has(a.code));

  const report: RuleReport = {
    blocked: items.filter((i) => i.status === 'BLOCK').length,
    warned: items.filter((i) => i.status === 'WARN').length,
    passed: items.filter((i) => i.status === 'PASS').length,
    skipped: items.filter((i) => i.status === 'SKIP').length,
    items,
    checkedAt: new Date().toISOString(),
    acks,
  };

  // 字段指纹在建卡时写入，重跑校验只保留、不改写：
  // 否则"改完字段点一下复检"就会把过期卡洗成最新，而工序其实还是旧的。
  const prevHash = (card.rule_check as { field_set_hash?: string } | null)?.field_set_hash;

  const { error: uErr } = await db
    .from('process_cards')
    .update({
      rule_check: {
        ...report,
        rule_version: '1.0',
        ...(prevHash ? { field_set_hash: prevHash } : {}),
      },
      blocked_count: report.blocked,
      warn_count: report.warned,
    })
    .eq('id', cardId);
  if (uErr) throw new Error(`写入规则校验结果失败：${uErr.message}`);

  return report;
}
