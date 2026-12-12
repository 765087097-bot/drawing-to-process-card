import type { SupabaseClient } from '@supabase/supabase-js';
import { embedTexts, EmbeddingError } from '@/lib/ai/embedding';
import { buildDrawingSummary } from '@/lib/process/generate';
import type { FieldSnapshot, DimensionSnapshot } from '@/lib/process/types';

/**
 * 工序卡向量归档：把「已生效的卡」写进向量库，供下一次相似检索召回。
 *
 * 为什么必须单独有这一步：
 *   检索侧（lib/process/similar.ts）靠 process_cards.embedding 找历史卡，
 *   但生成流程只读不写——卡确认/导出了，向量却一直是空，
 *   结果就是"库里卡越多、可召回的一张都没有"。这就是之前只有 3 张卡能进池子的原因。
 *
 * 写入时机：
 *   1) 批准（pending_approve → locked）时写一次，此时卡内容已定稿；
 *   2) 导出时兜底补写（历史卡或写入失败时补）；
 *   3) 批量回填脚本（scripts/backfill-embeddings.mjs）走 POST /api/admin/backfill-embeddings。
 *
 * 写什么：与检索侧同一个函数 buildDrawingSummary 产出的摘要（零件名+材料+螺纹+热处理+
 *   表面处理+粗糙度+主要尺寸）。两边共用一套拼装逻辑，否则查询向量和库内向量不在同一语义空间，
 *   相似度会整体失真——这是向量检索最常见的坑。
 *
 * 失败策略：只降级不阻断。向量写不进去不该让签审/导出失败，但要留下明确原因。
 */

export interface EmbedCardResult {
  status: 'embedded' | 'skipped' | 'failed';
  dim?: number;
  model?: string;
  reason?: string;
  summary?: string;
}

interface DbFieldLite {
  field_key: string;
  field_label: string | null;
  field_value: string | null;
  corrected_value: string | null;
  value_num: number | null;
  tol_upper: number | null;
  tol_lower: number | null;
  unit: string | null;
  review_status: string;
  seq: number;
}

/** 只允许对"已经能代表历史经验"的卡建向量：草稿阶段内容还会变，提前入池会污染检索 */
const EMBEDDABLE = [
  'confirmed',
  'pending_doc',
  'pending_review',
  'pending_quality',
  'pending_approve',
  'approved',
  'locked',
  'exported',
];

export async function embedCardById(
  db: SupabaseClient,
  cardId: string,
  ctx: { traceId?: string; force?: boolean } = {}
): Promise<EmbedCardResult> {
  const { data: card, error: cErr } = await db
    .from('process_cards')
    .select('id, card_no, drawing_id, status, embedding')
    .eq('id', cardId)
    .maybeSingle();
  if (cErr) return { status: 'failed', reason: `读取工序卡失败：${cErr.message}` };
  if (!card) return { status: 'failed', reason: '工序卡不存在' };

  if (!EMBEDDABLE.includes(card.status as string)) {
    return { status: 'skipped', reason: `状态 ${card.status} 不入池（只有确认后的卡才代表可用经验）` };
  }
  if (card.embedding && !ctx.force) {
    return { status: 'skipped', reason: '已有向量，跳过（要重算请传 force）' };
  }

  const { data: drawing, error: dErr } = await db
    .from('drawings')
    .select('id, drawing_no, part_name')
    .eq('id', card.drawing_id)
    .maybeSingle();
  if (dErr) return { status: 'failed', reason: `读取图纸失败：${dErr.message}` };

  const { data: fieldRows, error: fErr } = await db
    .from('drawing_fields')
    .select('field_key, field_label, field_value, corrected_value, value_num, tol_upper, tol_lower, unit, review_status, seq')
    .eq('drawing_id', card.drawing_id)
    .order('seq');
  if (fErr) return { status: 'failed', reason: `读取字段失败：${fErr.message}` };

  const fields: FieldSnapshot[] = [];
  const dimensions: DimensionSnapshot[] = [];
  for (const f of (fieldRows ?? []) as DbFieldLite[]) {
    if (f.review_status === 'rejected') continue;
    const value = (f.corrected_value ?? f.field_value ?? '').trim();
    if (f.field_key === 'dimension') {
      if (f.value_num === null) continue;
      dimensions.push({
        nominal: Number(f.value_num),
        tolUpper: f.tol_upper === null ? null : Number(f.tol_upper),
        tolLower: f.tol_lower === null ? null : Number(f.tol_lower),
        unit: f.unit,
        order: f.seq,
      });
    } else if (value) {
      fields.push({ key: f.field_key, label: f.field_label ?? f.field_key, value, unit: f.unit });
    }
  }

  const summary = buildDrawingSummary({
    partName: drawing?.part_name ?? fields.find((f) => f.key === 'part_name')?.value ?? null,
    material: fields.find((f) => f.key === 'material')?.value ?? null,
    fields,
    dimensions,
  });

  if (!summary.trim()) {
    return { status: 'skipped', reason: '摘要为空（图纸没有已确认字段），无法建向量' };
  }

  let res;
  try {
    res = await embedTexts([summary], { traceId: ctx.traceId, drawingId: card.drawing_id });
  } catch (e) {
    const err = e as EmbeddingError;
    const hint =
      err.code === 'NOT_PURCHASED'
        ? '百炼账号未开通 text-embedding-v3'
        : err.code === 'NO_KEY'
          ? '未配置 EMBEDDING_API_KEY'
          : err.message.slice(0, 160);
    return { status: 'failed', reason: hint, summary };
  }

  if (!res.vectors.length) return { status: 'skipped', reason: '未配置向量模型，跳过', summary };

  const vec = res.vectors[0];
  const { error: uErr } = await db
    .from('process_cards')
    .update({ embedding: vec as unknown as string })
    .eq('id', cardId);
  if (uErr) return { status: 'failed', reason: `写回向量失败：${uErr.message}`, summary };

  return { status: 'embedded', dim: vec.length, model: res.model, summary };
}
