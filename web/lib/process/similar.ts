import type { SupabaseClient } from '@supabase/supabase-js';
import { embedTexts, EmbeddingError } from '@/lib/ai/embedding';
import { thresholds } from '@/lib/env';

/**
 * 相似历史工序卡检索。
 *
 * 两条通道，优先级明确：
 *   1. 向量：图纸摘要 → 百炼 embedding → pgvector（match_similar_cards，只取已确认/locked 卡）。
 *   2. 结构化兜底：embedding 账号未开通或调用失败时启用，按「零件名 + 材料 + 图号族」加权。
 *
 * 为什么要兜底而不是直接报错：向量只是"找参考"，不是业务判定的必要条件。
 * 没有参考卡时生成仍然要做，但每道工序必须写清依据（字段/历史卡），
 * 写不出来的由数据库生成列 needs_confirm 强制人工确认。
 *
 * 相似度的口径必须写清楚，否则评审时无法判断"相似"是不是拍脑袋：
 *   向量通道：cosine 相似度。>=0.75 为高相似（同族强参考）；0.70–0.75 为中相似
 *   （参数可继承但须逐项人工确认）；0.45–0.70 为低相似（只允许参考工序顺序，参数不继承）。
 *   0.45 是召回线而非"相似"结论，低于它不进候选。
 *   为什么召回线不是 0.75：同一 embedding 模型下，不同零件族的历史卡 cosine 实测
 *   只有 0.44–0.57；若直接用 0.75 当召回线会永远 0 命中，参考功能失效。
 *   结构化通道：0.5×零件名二元组 Dice + 0.3×材料完全一致 + 0.2×图号族前缀一致，阈值 0.25。
 */

export type SimilarQuality = 'high' | 'medium' | 'low';

export interface SimilarStep {
  stepNo: string;
  stepName: string;
  stepContent: string | null;
  equipment: string | null;
  spindleRpm: number | null;
  feedRate: number | null;
  cutDepth: number | null;
  unitTime: number | null;
  setupTime: number | null;
  inspectionItem: string | null;
  inspectionMethod: string | null;
}

export interface SimilarCase {
  cardId: string;
  cardNo: string;
  drawingNo: string | null;
  partName: string | null;
  similarity: number;
  quality: SimilarQuality;
  method: 'vector' | 'structured';
  steps: SimilarStep[];
}

export interface RetrievalResult {
  cases: SimilarCase[];
  method: 'vector' | 'structured';
  /** 给人看的一句话说明，会存进 process_cards.similar_cases 供追溯 */
  note: string;
}

const STRUCTURED_MIN = 0.25;

/** 相似度分档；阈值来自 lib/env.ts，全站唯一来源 */
function qualityOf(similarity: number): SimilarQuality {
  if (similarity >= thresholds.similarMin) return 'high';
  if (similarity >= thresholds.similarMid) return 'medium';
  return 'low';
}

const QUALITY_LABEL: Record<SimilarQuality, string> = {
  high: '高（参数可继承）',
  medium: '中（只参考工序顺序与设备类型，参数不继承）',
  low: '低（仅参考工序顺序，参数不继承）',
};

interface CardLite {
  id: string;
  card_no: string;
  drawing_id: string;
  drawings:
    | { drawing_no: string | null; part_name: string | null }
    | { drawing_no: string | null; part_name: string | null }[]
    | null;
}

function drawingOf(card: CardLite): { drawing_no: string | null; part_name: string | null } {
  const d = card.drawings;
  if (Array.isArray(d)) return d[0] ?? { drawing_no: null, part_name: null };
  return d ?? { drawing_no: null, part_name: null };
}

function bigrams(input: string): Set<string> {
  const t = input.toUpperCase().replace(/[\s\-_/.]/g, '');
  const out = new Set<string>();
  if (t.length === 0) return out;
  if (t.length === 1) {
    out.add(t);
    return out;
  }
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}

function dice(a: string, b: string): number {
  const A = bigrams(a);
  const B = bigrams(b);
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return (2 * inter) / (A.size + B.size);
}

function normMaterial(s: string | null): string {
  return (s ?? '').toUpperCase().replace(/\s+/g, '');
}

/** 图号族：DWG-001 / DWG-001-02 同族为 DWG */
function familyOf(drawingNo: string | null): string {
  return (drawingNo ?? '').split('-')[0].toUpperCase();
}

async function loadSteps(db: SupabaseClient, cardIds: string[]): Promise<Map<string, SimilarStep[]>> {
  const map = new Map<string, SimilarStep[]>();
  if (cardIds.length === 0) return map;

  const { data, error } = await db
    .from('process_steps')
    .select(
      'card_id, step_no, step_name, step_content, equipment, spindle_rpm, feed_rate, cut_depth, unit_time_min, setup_time_min, inspection_item, inspection_method'
    )
    .in('card_id', cardIds)
    .order('seq');
  if (error) throw new Error(`读取历史工序失败：${error.message}`);

  for (const s of data ?? []) {
    const arr = map.get(s.card_id as string) ?? [];
    arr.push({
      stepNo: s.step_no as string,
      stepName: s.step_name as string,
      stepContent: (s.step_content as string | null) ?? null,
      equipment: (s.equipment as string | null) ?? null,
      spindleRpm: s.spindle_rpm === null ? null : Number(s.spindle_rpm),
      feedRate: s.feed_rate === null ? null : Number(s.feed_rate),
      cutDepth: s.cut_depth === null ? null : Number(s.cut_depth),
      unitTime: s.unit_time_min === null ? null : Number(s.unit_time_min),
      setupTime: s.setup_time_min === null ? null : Number(s.setup_time_min),
      inspectionItem: (s.inspection_item as string | null) ?? null,
      inspectionMethod: (s.inspection_method as string | null) ?? null,
    });
    map.set(s.card_id as string, arr);
  }
  return map;
}

async function loadPartNames(db: SupabaseClient, drawingIds: string[]): Promise<Map<string, string | null>> {
  const map = new Map<string, string | null>();
  const uniq = [...new Set(drawingIds.filter(Boolean))];
  if (uniq.length === 0) return map;
  const { data } = await db.from('drawings').select('id, part_name').in('id', uniq);
  for (const d of data ?? []) map.set(d.id as string, (d.part_name as string | null) ?? null);
  return map;
}

/** 零件族判定：零件名归一后相同，或前 3 个字符相同（法兰盘/法兰盘-带颈 视为同族） */
function sameFamily(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const norm = (s: string) => s.replace(/[\s\-_（）()]/g, '').toLowerCase();
  const x = norm(a);
  const y = norm(b);
  if (x === y) return true;
  return x.slice(0, 3) === y.slice(0, 3);
}

export interface RetrievalArgs {  drawingId: string;
  /** 同一次生成的 trace_id：让 embedding 调用能和后续模型调用串成一条链 */
  traceId?: string;
  drawingNo: string | null;
  partName: string | null;
  material: string | null;
  /** 用于 embed 的图纸摘要：零件名 + 材料 + 关键规格 + 主要尺寸 */
  summary: string;
}

export async function findSimilarCards(db: SupabaseClient, args: RetrievalArgs): Promise<RetrievalResult> {
  const topN = thresholds.similarTopN;
  const recallMin = thresholds.similarRecallMin;

  // ---------- 通道 1：向量 ----------
  try {
    const { vectors } = await embedTexts([args.summary], {
      drawingId: args.drawingId,
      traceId: args.traceId,
    });
    const { data, error } = await db.rpc('match_similar_cards', {
      query_embedding: vectors[0],
      exclude_drawing: args.drawingId,
      // 多取几倍候选：卡片里有「只有识别结果、没有工序」的卡（校准集就是这样），
      // 它们相似度可能更高，但拿去当工序依据只会被模型编造，必须在排序阶段让位。
      match_count: Math.max(topN * 3, topN),
      min_similarity: recallMin,
    });
    if (error) throw new Error(error.message);

    const rows = (data ?? []) as {
      card_id: string;
      drawing_id: string;
      drawing_no: string | null;
      card_no: string;
      similarity: number | string;
    }[];

    // 召回为空时不能就此收工：说明向量空间里没有可用参考，再按结构化属性找一次
    if (rows.length === 0) {
      return structuredSearch(db, args, topN, `向量检索无候选（cosine<${recallMin}）`);
    }

    const steps = await loadSteps(db, rows.map((r) => r.card_id));
    const partNames = await loadPartNames(db, rows.map((r) => r.drawing_id));
    const cases: SimilarCase[] = rows.map((r) => {
      const similarity = Math.round(Number(r.similarity) * 1000) / 1000;
      return {
        cardId: r.card_id,
        cardNo: r.card_no,
        drawingNo: r.drawing_no,
        partName: partNames.get(r.drawing_id) ?? null,
        similarity,
        quality: qualityOf(similarity),
        method: 'vector',
        steps: steps.get(r.card_id) ?? [],
      };
    });

    // 有工序内容的卡优先占位：没有工序的卡只能说明「同类零件长什么样」，
    // 让它挤掉真有工序可参考的卡，等于把最有用的一条依据换成了噪音。
    const withSteps = cases.filter((c) => c.steps.length > 0);
    const withoutSteps = cases.filter((c) => c.steps.length === 0);
    const ranked = [...withSteps, ...withoutSteps].slice(0, topN);

    // 跨零件族的低相似卡不进 prompt：
    // 它们是"看起来像、其实不是一类件"，把这种上下文喂给生成模型，最容易诱发参数幻觉
    // （RAG 实测：top-5 全是 0.5x 的边缘命中时，模型会硬编细节而不是说"没有依据"）。
    // 同族低相似仍然保留——同族至少工序路线可参考。
    const kept = ranked.filter(
      (c) => c.quality !== 'low' || sameFamily(args.partName, c.partName)
    );
    const dropped = ranked.length - kept.length;

    const high = kept.filter((c) => c.quality === 'high').length;
    const medium = kept.filter((c) => c.quality === 'medium').length;
    const low = kept.filter((c) => c.quality === 'low').length;

    return {
      cases: kept,
      method: 'vector',
      note:
        `向量检索（cosine≥${recallMin} 召回线，候选 ${cases.length} 张）：取 ${kept.length} 张` +
        `（高 ${high} / 中 ${medium} / 低 ${low}）` +
        (withoutSteps.length > 0
          ? `；其中 ${kept.filter((c) => c.steps.length === 0).length} 张无工序内容（仅识别结果，只作同类参考、不作工序依据）`
          : '') +
        (dropped > 0 ? `；已剔除 ${dropped} 张跨零件族的低相似卡（不提供依据，避免诱导编造）` : '') +
        `；有工序的卡优先占位；高≥${thresholds.similarMin}、中≥${thresholds.similarMid}，低相似卡只参考工序顺序、参数不继承`,
    };
  } catch (e) {
    const err = e as EmbeddingError;
    const reason = err.code === 'NOT_PURCHASED' ? 'embedding 模型未开通' : err.message.slice(0, 120);
    return structuredSearch(db, args, topN, reason);
  }
}

async function structuredSearch(
  db: SupabaseClient,
  args: RetrievalArgs,
  topN: number,
  fallbackReason: string
): Promise<RetrievalResult> {
  const { data, error } = await db
    .from('process_cards')
    .select('id, card_no, drawing_id, drawings(drawing_no, part_name)')
    .in('status', ['confirmed', 'locked', 'exported'])
    .neq('drawing_id', args.drawingId)
    .limit(200);
  if (error) throw new Error(`读取历史卡失败：${error.message}`);

  const cards = (data ?? []) as unknown as CardLite[];
  const newName = args.partName ?? '';
  const newMat = normMaterial(args.material);
  const newFamily = familyOf(args.drawingNo);
  const historicalDrawingIds = [...new Set(cards.map((c) => c.drawing_id))];

  // 历史卡的材料取自已确认字段（与生成时使用同一口径）
  const materialByDrawing = new Map<string, string | null>();
  if (historicalDrawingIds.length > 0) {
    const { data: mf, error: mErr } = await db
      .from('drawing_fields')
      .select('drawing_id, field_value, corrected_value')
      .eq('field_key', 'material')
      .in('drawing_id', historicalDrawingIds);
    if (mErr) throw new Error(`读取历史材料失败：${mErr.message}`);
    for (const f of mf ?? []) {
      materialByDrawing.set(
        f.drawing_id as string,
        ((f.corrected_value as string | null) ?? (f.field_value as string | null)) ?? null
      );
    }
  }

  const results = cards
    .map((c) => {
      const d = drawingOf(c);
      const nameSim = newName && d.part_name ? dice(newName, d.part_name) : 0;
      const histMat = normMaterial(materialByDrawing.get(c.drawing_id) ?? null);
      const materialSim = newMat && histMat && newMat === histMat ? 1 : 0;
      const histFamily = familyOf(d.drawing_no);
      const familySim = newFamily && histFamily && newFamily === histFamily ? 1 : 0;
      const similarity = 0.5 * nameSim + 0.3 * materialSim + 0.2 * familySim;
      return { card: c, drawing: d, similarity };
    })
    .filter((r) => r.similarity >= STRUCTURED_MIN)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, topN);

  const steps = await loadSteps(
    db,
    results.map((r) => r.card.id)
  );

  const cases: SimilarCase[] = results.map((r) => {
    const similarity = Math.round(r.similarity * 1000) / 1000;
    return {
      cardId: r.card.id,
      cardNo: r.card.card_no,
      drawingNo: r.drawing.drawing_no,
      partName: r.drawing.part_name,
      similarity,
      quality: qualityOf(similarity),
      method: 'structured',
      steps: steps.get(r.card.id) ?? [],
    };
  });

  const prefix = fallbackReason.includes('无候选')
    ? fallbackReason
    : `向量检索不可用（${fallbackReason}）`;

  return {
    cases,
    method: 'structured',
    note:
      `${prefix}；改用结构化检索` +
      `（零件名 50% + 材料 30% + 图号族 20%，阈值 ${STRUCTURED_MIN}）：` +
      (cases.length > 0
        ? `命中 ${cases.length} 张（${cases.map((c) => `${c.cardNo} ${QUALITY_LABEL[c.quality]}`).join('、')}）`
        : '无命中'),
  };
}
