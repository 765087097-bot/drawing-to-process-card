import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * 修正反馈：把“人工改过什么”汇总成两类东西——
 *   ① 台账页面的改进建议（真实计数，带样本量）；
 *   ② 生成 prompt 里的一句提醒（只放反复出现的错误，避免被单次修改带偏）。
 *
 * 不做自动调参/自动改 prompt：修正样本量还很小，自动学习会把噪声当成规律。
 * 这里只做“可解释的提醒”，改不改规则由人决定。
 */

export interface CorrectionInsight {
  kind: 'field' | 'step';
  key: string;
  label: string;
  count: number;
  examples: string[];
}

export const STEP_FIELD_LABELS: Record<string, string> = {
  step_content: '工序内容',
  equipment: '设备',
  fixture: '夹具',
  tool: '刀具',
  gauge: '量具',
  spindle_rpm: '转速',
  feed_rate: '进给',
  cut_depth: '切深',
  cooling: '冷却',
  unit_time_min: '单件工时',
  setup_time_min: '准备工时',
  inspection_item: '检验项',
  inspection_method: '检验方法',
  first_article: '首件检验',
  patrol_freq: '巡检频次',
};

interface FieldRow {
  field_key: string;
  field_label: string | null;
  field_value: string | null;
  corrected_value: string | null;
}

interface StepEditRow {
  field: string;
  old_value: string | null;
  new_value: string | null;
}

export async function collectCorrectionInsights(
  db: SupabaseClient
): Promise<{ insights: CorrectionInsight[]; stepEditAvailable: boolean }> {
  const insights: CorrectionInsight[] = [];

  const { data: fieldRows } = await db
    .from('drawing_fields')
    .select('field_key, field_label, field_value, corrected_value')
    .eq('review_status', 'corrected')
    .order('reviewed_at', { ascending: false })
    .limit(500);

  const fieldGroups = new Map<string, { label: string; rows: FieldRow[] }>();
  for (const f of (fieldRows ?? []) as FieldRow[]) {
    const g = fieldGroups.get(f.field_key) ?? { label: f.field_label ?? f.field_key, rows: [] };
    g.rows.push(f);
    fieldGroups.set(f.field_key, g);
  }
  for (const [key, g] of fieldGroups) {
    insights.push({
      kind: 'field',
      key,
      label: g.label,
      count: g.rows.length,
      examples: g.rows
        .slice(0, 2)
        .map((r) => `「${r.field_value ?? '空'}」→「${r.corrected_value ?? '空'}」`),
    });
  }

  // 005 未执行时表不存在：不让生成流程因此失败
  const { data: editRows, error: editErr } = await db
    .from('step_edits')
    .select('field, old_value, new_value')
    .order('created_at', { ascending: false })
    .limit(500);
  const stepEditAvailable = !editErr;

  if (!editErr) {
    const stepGroups = new Map<string, StepEditRow[]>();
    for (const e of (editRows ?? []) as StepEditRow[]) {
      const list = stepGroups.get(e.field) ?? [];
      list.push(e);
      stepGroups.set(e.field, list);
    }
    for (const [field, rows] of stepGroups) {
      insights.push({
        kind: 'step',
        key: field,
        label: STEP_FIELD_LABELS[field] ?? field,
        count: rows.length,
        examples: rows
          .slice(0, 2)
          .map((r) => `「${r.old_value ?? '空'}」→「${r.new_value ?? '空'}」`),
      });
    }
  }

  insights.sort((a, b) => b.count - a.count);
  return { insights, stepEditAvailable };
}

/**
 * 生成 prompt 用的提醒：只取出现 ≥2 次的修正，
 * 单次修改可能只是这张图的特殊情况，写进 prompt 会误导后续生成。
 */
export function buildCorrectionHintLines(insights: CorrectionInsight[]): string[] {
  return insights
    .filter((i) => i.count >= 2)
    .slice(0, 5)
    .map((i) =>
      i.kind === 'field'
        ? `字段「${i.label}」历史上被人工改正 ${i.count} 次（例：${i.examples[0] ?? ''}）；抽取时严格按图纸原文，不确定就留空待复核。`
        : `工序字段「${i.label}」历史上被人工修改 ${i.count} 次（例：${i.examples[0] ?? ''}）；生成时拿不准就留空，不要按经验补值。`
    );
}
