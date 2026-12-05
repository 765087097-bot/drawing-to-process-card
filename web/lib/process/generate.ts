import type { FieldSnapshot, DimensionSnapshot } from '@/lib/process/types';
import { equipmentPromptLines, resolveEquipment, availableMachines } from '@/lib/process/equipment';
import type { SimilarCase, SimilarStep } from '@/lib/process/similar';
import { thresholds } from '@/lib/env';

/**
 * 工序卡草稿生成：prompt 构造 + 模型输出的确定性校验。
 *
 * 为什么把"生成"和"校验"分开：
 *   prompt 只是请求，模型可以不听；校验才是保证。所有"不许编造"的约束
 *   必须在服务端再查一遍，不能只在 prompt 里写一句"请不要编造"。
 *
 * 三条硬约束（对应企业要求：AI 只出草稿，人必须确认）：
 *   1. 每道工序必须有依据（历史卡 / 图纸字段），说不出来 basis_type=none，
 *      数据库生成列 needs_confirm 自动置 true，页面标红强制人工确认；
 *   2. 设备必须落在设备能力清单内且状态为"可用"，否则置空并降级为待确认；
 *   3. 转速/进给/切深/工时只在引用历史卡工序时才允许有值，且用历史卡的值覆盖模型值，
 *      避免出现"看起来像实测"的编造参数。
 */

export interface GenInput {
  drawingNo: string | null;
  partName: string | null;
  fields: FieldSnapshot[];
  dimensions: DimensionSnapshot[];
  cases: SimilarCase[];
  /** 来自真实人工修正记录的提醒（只含反复出现的错误），可为空 */
  correctionHints?: string[];
}

export interface DraftStep {
  seq: number;
  step_no: string;
  step_name: string;
  step_content: string | null;
  equipment: string | null;
  fixture: string | null;
  tool: string | null;
  gauge: string | null;
  spindle_rpm: number | null;
  feed_rate: number | null;
  cut_depth: number | null;
  cooling: string | null;
  unit_time_min: number | null;
  setup_time_min: number | null;
  inspection_item: string | null;
  inspection_method: string | null;
  first_article: boolean | null;
  patrol_freq: string | null;
  operator: string | null;
  basis_type: 'history' | 'field' | 'rule' | 'manual' | 'none';
  basis: string | null;
  basis_ref: Record<string, unknown> | null;
}

export interface ValidateResult {
  steps: DraftStep[];
  issues: string[];
  warnings: string[];
}

function fmtTol(d: DimensionSnapshot): string {
  const base = `${d.nominal}${d.unit ? ` ${d.unit}` : ''}`;
  if (d.tolUpper === null && d.tolLower === null) return base;
  const up = d.tolUpper === null ? '?' : d.tolUpper > 0 ? `+${d.tolUpper}` : String(d.tolUpper);
  const low = d.tolLower === null ? '?' : String(d.tolLower);
  return `${base}（${up}/${low}）`;
}

export function buildDrawingSummary(input: {
  partName: string | null;
  material: string | null;
  fields: FieldSnapshot[];
  dimensions: DimensionSnapshot[];
}): string {
  const pick = (k: string) => input.fields.find((f) => f.key === k)?.value ?? '';
  const parts = [
    input.partName ?? '',
    input.material ?? '',
    pick('thread'),
    pick('heat_treatment'),
    pick('surface_treatment'),
    pick('surface_roughness'),
    input.dimensions.length > 0
      ? `主要尺寸 ${input.dimensions
          .slice(0, 6)
          .map((d) => fmtTol(d))
          .join('、')}`
      : '',
  ];
  return parts.filter(Boolean).join('；');
}

export function buildGeneratePrompt(input: GenInput): string {
  const fieldLines =
    input.fields.length > 0
      ? input.fields.map((f) => `- ${f.label}（${f.key}）：${f.value}${f.unit ? ` ${f.unit}` : ''}`).join('\n')
      : '（无）';
  const dimLines =
    input.dimensions.length > 0
      ? input.dimensions.map((d, i) => `- #${i + 1} ${fmtTol(d)}`).join('\n')
      : '（无带公差尺寸）';

  const historyBlock =
    input.cases.length > 0
      ? input.cases
          .map((c) => {
            const steps =
              c.steps.length > 0
                ? c.steps
                    .map(
                      (s) =>
                        `  ${s.stepNo} ${s.stepName}｜${s.stepContent ?? ''}｜设备 ${s.equipment ?? '—'}${
                          s.spindleRpm ? `｜S${s.spindleRpm}` : ''
                        }${s.feedRate ? ` F${s.feedRate}` : ''}${s.cutDepth ? ` ap${s.cutDepth}` : ''}`
                    )
                    .join('\n')
                : '  （该历史卡只录入了图纸识别结果、没有工序内容：只能参考它是同类零件，不得以它为工序依据，basis_type 不要写 history）';
            const qualityLabel =
              c.quality === 'high'
                ? '高相似，可作强参考，参数可继承'
                : c.quality === 'medium'
                  ? '中相似，只参考工序顺序与设备类型，转速/进给/切深/工时一律不得照抄'
                  : '低相似，只能参考工序顺序，不得照抄任何参数';
            return `【历史卡 ${c.cardNo}】图号 ${c.drawingNo ?? '—'}，零件 ${c.partName ?? '—'}，相似度 ${c.similarity.toFixed(
              2
            )}（${qualityLabel}）
${steps}`;
          })
          .join('\n\n')
      : '（本次没有可参考的历史卡；依据只能引用图纸字段，无法引用历史卡）';

  const hintBlock =
    input.correctionHints && input.correctionHints.length > 0
      ? `【历史人工修正提醒（来自真实核对记录，仅作警惕，不得当作编造依据）】\n${input.correctionHints
          .map((h) => `- ${h}`)
          .join('\n')}\n\n`
      : '';

  return `请为下面这张客户图纸编制工序卡草稿。

【零件】图号 ${input.drawingNo ?? '—'}，名称 ${input.partName ?? '—'}

【已人工确认的图纸字段】
${fieldLines}

【带公差/配合的尺寸】
${dimLines}

${hintBlock}【可用设备（只能从这里选，外协写"外协"）】
${equipmentPromptLines()}

${historyBlock}

【编制要求】
1. 工序顺序须完整：下料 → 粗加工 → 精加工 → 螺纹/孔加工 → 去毛刺 → 表面处理（图纸有此要求时才排）→ 终检。
   任何零件都不得省略"去毛刺"和"终检"。
   图纸写了热处理（调质/固溶/正火/淬火/时效等）时，必须单列一道「热处理（外协）」工序，并在工序内容里写明硬度或温度区间
   （图纸只写"固溶处理（材料供货态）"这类状态时，照抄图纸原文，不要自拟硬度值）。
   图纸写了表面处理（发黑/钝化/镀锌/磷化等）时，「表面处理」工序必须同时给出膜厚与外观检验项
   （inspection_item 写"膜厚/外观"，inspection_method 写"膜厚仪抽检 + 目视全检"之类的具体方式）。
2. 一道工序只做一类加工；同一台设备上的多道工序可以拆开，便于现场分派。
3. 工序内容要写清"夹什么、加工到多少"，数值必须来自上面的字段或尺寸，不得另编。
4. 设备只能从上面的可用设备清单选择，写"型号 + 设备类型"；外协工序写"外协"。
5. 转速、进给、切深、单件工时、准备工时：
   - 只有引用历史卡中某道工序时才允许填写，并直接照抄该工序的值；
   - 引用标注为"低相似"（相似度低于中相似线 ${thresholds.similarMid}）的历史卡时，参数一律填 null，只能参考工序顺序；
   - 其余情况一律填 null，由工艺员现场确定。绝对不要凭经验估一个数。
6. 检验项/检验方法：只针对图纸上有公差、配合、粗糙度、螺纹要求的特征设置；普通自由尺寸不必逐项列。
7. 每道工序必须给出依据：
   - basis_type = "history"：引用某张历史卡的某道工序，basis_ref 写 {"card_no":"...","step_no":"..."}；
     历史卡标注「没有工序内容」时不得引用，该工序改用 field 依据；
   - basis_type = "field"：依据图纸字段，basis_ref 写 {"field_key":"...","value":"..."}；
     · 引用上面的字段时，value 必须是该字段确认值的**原样片段**（照抄，不改写、不拼接、不概括）；
     · 引用带公差尺寸时，field_key 写 "dimension"，value 写该尺寸的编号，例如 "#3"；
     · 一道工序用到多个字段时，选最关键的那一个写进 basis_ref，其余写在 basis 的文字里；
   - 找不到依据时 basis_type = "none"，basis 写"待工艺员确认"，不要编造依据。
   basis 用一句中文写清"因为图纸上有什么，所以这道工序做什么"。
8. 图纸没写的材料、热处理、表面处理、公差、数量，一律不得自行补齐。

【输出格式】只输出一个 JSON 对象，不要 markdown 代码块，不要解释：
{
  "steps": [
    {
      "step_name": "下料",
      "step_content": "圆钢 φ160 锯切至 32mm",
      "equipment": "GB4028 带锯床",
      "fixture": null,
      "tool": null,
      "gauge": null,
      "spindle_rpm": null,
      "feed_rate": null,
      "cut_depth": null,
      "cooling": null,
      "unit_time_min": null,
      "setup_time_min": null,
      "inspection_item": null,
      "inspection_method": null,
      "first_article": true,
      "patrol_freq": null,
      "operator": null,
      "basis_type": "field",
      "basis": "图纸给出总长 32mm，按下料工序锯切到位",
      "basis_ref": {"field_key": "drawing_no", "value": "${input.drawingNo ?? ''}"}
    }
  ]
}`;
}

// ---------------- 校验 ----------------

function toText(v: unknown): string | null {
  if (typeof v === 'string') {
    const s = v.trim();
    return s ? s : null;
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function toBool(v: unknown): boolean | null {
  if (v === true || v === '是' || v === 'true') return true;
  if (v === false || v === '否' || v === 'false') return false;
  return null;
}

const BASIS_TYPES = new Set(['history', 'field', 'rule', 'manual', 'none']);

function findHistoryStep(
  ref: Record<string, unknown> | null,
  cases: SimilarCase[]
): { card: SimilarCase; step: SimilarStep } | null {
  const cardNo = toText(ref?.card_no);
  const stepNo = toText(ref?.step_no);
  if (!cardNo) return null;
  const card = cases.find((c) => c.cardNo === cardNo);
  if (!card) return null;
  const step = stepNo ? card.steps.find((s) => s.stepNo === stepNo) : null;
  if (!step) return null;
  return { card, step };
}

export function validateDraft(
  modelJson: unknown,
  ctx: { allowedFields: Map<string, string>; dimensions: DimensionSnapshot[]; cases: SimilarCase[] }
): ValidateResult {
  const issues: string[] = [];
  const warnings: string[] = [];

  const rawSteps = (modelJson as { steps?: unknown })?.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    throw new Error('模型没有输出任何工序（steps 为空）');
  }

  const steps: DraftStep[] = [];
  let clearedParams = 0;
  let clearedEquipment = 0;

  for (const item of rawSteps.slice(0, 30)) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const name = toText(o.step_name);
    if (!name) {
      issues.push('有一道工序缺少工序名称，已丢弃');
      continue;
    }

    let basisType = (toText(o.basis_type) ?? 'none') as DraftStep['basis_type'];
    if (!BASIS_TYPES.has(basisType)) basisType = 'none';
    let basis = toText(o.basis);
    let basisRef =
      o.basis_ref && typeof o.basis_ref === 'object' && !Array.isArray(o.basis_ref)
        ? (o.basis_ref as Record<string, unknown>)
        : null;

    let historyHit: { card: SimilarCase; step: SimilarStep } | null = null;

    if (basisType === 'history') {
      historyHit = findHistoryStep(basisRef, ctx.cases);
      if (!historyHit) {
        issues.push(`工序「${name}」引用的历史卡/工序不在本次检索结果中，依据已降级为待确认`);
        basis = `【依据未通过校验】${basis ?? '模型声称引用历史卡，但卡号或工序号对不上'}`;
        basisType = 'none';
        basisRef = null;
      }
    } else if (basisType === 'field') {
      const key = toText(basisRef?.field_key);
      const claimed = toText(basisRef?.value);
      // 尺寸是一组值而不是单个字段，按公称值/原文包含关系核对；
      // 模型也常按 prompt 里的编号引用（"#3"），编号必须落在本次尺寸清单范围内。
      const dimIndex = claimed && /^#(\d+)$/.exec(claimed.trim());
      const dimOk =
        key === 'dimension' &&
        claimed !== null &&
        ((dimIndex && Number(dimIndex[1]) >= 1 && Number(dimIndex[1]) <= ctx.dimensions.length) ||
          ctx.dimensions.some((d) => fmtTol(d).includes(claimed) || claimed.includes(String(d.nominal))));
      const actual = key ? ctx.allowedFields.get(key) : undefined;
      // 长文本（技术要求、材料说明）允许引用片段：模型常写"技术要求第 5 条…"，
      // 只要片段确实出自已确认值就算有依据；短值（材料牌号、版本号）必须完全一致，
      // 否则 1.7225 引用成 1.72 也会被放过。
      const snippetOk =
        claimed !== null &&
        actual !== undefined &&
        claimed.length >= 4 &&
        (actual.includes(claimed) || claimed.includes(actual));
      const fieldOk =
        key === 'dimension' ? dimOk : Boolean(key) && actual !== undefined && (claimed === null || claimed === actual || snippetOk);
      if (!fieldOk) {
        issues.push(`工序「${name}」引用的图纸字段不存在或与确认值不一致，依据已降级为待确认`);
        basis = `【依据未通过校验】${basis ?? '模型引用的字段不在已确认字段中'}`;
        basisType = 'none';
        basisRef = null;
      }
    } else if (basisType === 'rule') {
      // 规则库（process_rules）在第 6 步才启用，本阶段不接受 rule 依据
      issues.push(`工序「${name}」引用了规则，但规则校验尚未启用，依据已降级为待确认`);
      basis = `【依据未通过校验】${basis ?? ''}`.trim();
      basisType = 'none';
      basisRef = null;
    } else if (basisType !== 'none') {
      basisType = 'none';
    }

    if (!basis) basis = null;

    // 设备校验：清单内可用 → 保留；不可用/不认识 → 置空并强制确认
    let equipment = toText(o.equipment);
    if (equipment) {
      const r = resolveEquipment(equipment);
      if (!r.known) {
        issues.push(`工序「${name}」的设备「${equipment}」不在设备能力清单内，已置空`);
        equipment = null;
        clearedEquipment++;
        basisType = 'none';
        basis = `【设备不在清单内】${basis ?? '设备需工艺员指定'}`;
      } else if (r.machine && r.machine.status !== '可用') {
        issues.push(
          `工序「${name}」的设备「${equipment}」当前状态为${r.machine.status}，已置空，请改派可用设备`
        );
        equipment = null;
        clearedEquipment++;
        basisType = 'none';
        basis = `【设备${r.machine.status}】${basis ?? '请改派可用设备'}`;
      }
    }

    // 参数：仅历史卡引用允许有值，且以历史卡为准
    const rawParams = {
      spindle_rpm: toNum(o.spindle_rpm),
      feed_rate: toNum(o.feed_rate),
      cut_depth: toNum(o.cut_depth),
      unit_time_min: toNum(o.unit_time_min),
      setup_time_min: toNum(o.setup_time_min),
    };
    let params = rawParams;
    if (historyHit) {
      if (historyHit.card.quality === 'low') {
        // 低相似卡只允许参考工序顺序：参数一律不继承，避免把别的零件族参数当成本件结论
        params = {
          spindle_rpm: null,
          feed_rate: null,
          cut_depth: null,
          unit_time_min: null,
          setup_time_min: null,
        };
        warnings.push(
          `工序「${name}」引用的历史卡 ${historyHit.card.cardNo} 相似度 ${historyHit.card.similarity.toFixed(
            2
          )}（低），参数未继承，需现场确认`
        );
        basis = `${basis ?? ''}（低相似参考，参数未继承）`.trim();
      } else if (historyHit.card.quality === 'medium') {
        // 中相似（0.70–0.75）：这条线的统计依据是"允许 7.3% 跨族误入，代价可控"，
        // 而"代价可控"的前提正是参数不继承——误入的卡只能提供工序顺序，不会变成错参数。
        // 一旦在这一档继承参数，7.3% 就变成真实的错参数风险，0.70 相对 0.75 的取舍也就不成立。
        params = {
          spindle_rpm: null,
          feed_rate: null,
          cut_depth: null,
          unit_time_min: null,
          setup_time_min: null,
        };
        warnings.push(
          `工序「${name}」参考的中相似卡 ${historyHit.card.cardNo}（相似度 ${historyHit.card.similarity.toFixed(
            2
          )}）只借工序顺序，参数未继承，需按本件图纸确定`
        );
        basis = `${basis ?? ''}（中相似参考，参数未继承）`.trim();
      } else {
        params = {
          spindle_rpm: historyHit.step.spindleRpm,
          feed_rate: historyHit.step.feedRate,
          cut_depth: historyHit.step.cutDepth,
          unit_time_min: historyHit.step.unitTime,
          setup_time_min: historyHit.step.setupTime,
        };
      }
    } else if (Object.values(rawParams).some((v) => v !== null)) {
      clearedParams++;
    }

    steps.push({
      seq: 0,
      step_no: '',
      step_name: name,
      step_content: toText(o.step_content),
      equipment,
      fixture: toText(o.fixture),
      tool: toText(o.tool),
      gauge: toText(o.gauge),
      spindle_rpm: params.spindle_rpm,
      feed_rate: params.feed_rate,
      cut_depth: params.cut_depth,
      cooling: toText(o.cooling),
      unit_time_min: params.unit_time_min,
      setup_time_min: params.setup_time_min,
      inspection_item: toText(o.inspection_item),
      inspection_method: toText(o.inspection_method),
      first_article: toBool(o.first_article),
      patrol_freq: toText(o.patrol_freq),
      operator: toText(o.operator),
      basis_type: basisType,
      basis,
      basis_ref: basisRef,
    });
  }

  // 工序号：企业十位制，由服务端重排，不信任模型的自编号
  steps.forEach((s, i) => {
    s.seq = i + 1;
    s.step_no = String(s.seq * 5).padStart(2, '0');
  });

  if (clearedParams > 0) {
    warnings.push(`有 ${clearedParams} 道工序填写了无历史依据的转速/进给/切深/工时，已置空待工艺员确定`);
  }
  if (clearedEquipment > 0) {
    warnings.push(`有 ${clearedEquipment} 道工序的设备不在可用清单内，已置空并强制人工确认`);
  }
  if (!steps.some((s) => s.step_name.includes('终检'))) {
    warnings.push('缺少"终检"工序，请工艺员补充');
  }
  if (!steps.some((s) => s.step_name.includes('去毛刺'))) {
    warnings.push('缺少"去毛刺"工序，请工艺员补充');
  }
  const unknownEquip = steps.filter((s) => s.equipment).length;
  if (unknownEquip === 0 && steps.length > 0) {
    warnings.push('所有工序设备均为空，请工艺员指定（清单内可用设备见设备能力表）');
  }

  return { steps, issues, warnings };
}

/** 校验设备是否可用，供接口返回与页面展示复用 */
export function equipmentAudit(steps: { equipment: string | null }[]): {
  total: number;
  assigned: number;
  available: number;
} {
  const usable = new Set(availableMachines().map((m) => m.model.toUpperCase()));
  let assigned = 0;
  let ok = 0;
  for (const s of steps) {
    if (!s.equipment) continue;
    assigned++;
    const r = resolveEquipment(s.equipment);
    if (r.isStation || (r.machine && r.machine.status === '可用' && usable.has(r.machine.model.toUpperCase()))) ok++;
  }
  return { total: steps.length, assigned, available: ok };
}
