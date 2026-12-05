import meta from './rules.json';
import { resolveEquipment } from './equipment';
import { analyzeDuplicateSteps } from './duplicate-steps';
import { thresholds } from '@/lib/env';

/**
 * R01–R20 规则库：元数据在 rules.json（同时是入库的单一来源），判定逻辑在本文件。
 *
 * 为什么判定不放进数据库：规则要读图纸字段、尺寸链、工序行、设备清单，
 * 用 JSON 表达式拼一个解释器只会更难维护、更难测试。数据库存的是
 * 规则编号、说明、阈值和依据出处（可追溯），判定由受版本控制的代码完成。
 *
 * 最重要的约定：**没数据源就 SKIP，绝不假装 PASS**。
 * PDM 版本、GD&T、孔系、图像 DPI 这些当前系统没有接入，
 * 对应规则一律 SKIP 并写明缺什么，避免评审时把“没查出问题”误读成“没有问题”。
 */

export type RuleStatus = 'PASS' | 'WARN' | 'BLOCK' | 'SKIP';

export interface RuleMeta {
  code: string;
  name: string;
  category: 'required' | 'range' | 'sequence' | 'material' | 'equipment' | 'consistency' | 'format';
  severity: 'block' | 'warn' | 'info';
  condition: Record<string, unknown>;
  assertion: Record<string, unknown>;
  message: string;
  hint: string;
  source: string;
}

export const RULE_META = meta as RuleMeta[];

export interface RuleStep {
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

export interface RuleContext {
  drawing: {
    drawing_no: string | null;
    drawing_version: string | null;
    avg_confidence: number | null;
    page_count: number;
  };
  /** 已确认字段：corrected_value 优先 */
  fields: Map<string, string>;
  dimensions: { nominal: number; tolUpper: number | null; tolLower: number | null; unit: string | null }[];
  steps: RuleStep[];
  quantity: number | null;
}

export interface RuleOutcome {
  status: RuleStatus;
  detail: string;
}

const PASS = (detail: string): RuleOutcome => ({ status: 'PASS', detail });
const WARN = (detail: string): RuleOutcome => ({ status: 'WARN', detail });
const BLOCK = (detail: string): RuleOutcome => ({ status: 'BLOCK', detail });
const SKIP = (detail: string): RuleOutcome => ({ status: 'SKIP', detail });

function has(step: RuleStep, re: RegExp): boolean {
  return re.test(`${step.step_name} ${step.step_content ?? ''}`);
}

function findSteps(ctx: RuleContext, re: RegExp): RuleStep[] {
  return ctx.steps.filter((s) => has(s, re));
}

const SURFACE_STEP = /表面处理|热喷|喷锌|喷塑|喷漆|镀|氧化|钝化|发黑|涂装|磷化/;
const SURFACE_INSPECT = /膜厚|厚度|外观|附着力|盐雾|镀层|涂层/;
const HEAT_STEP = /热处理|淬火|回火|调质|正火|退火|渗碳|时效|固溶/;

/** 工序阶段：数字越大越靠后，用于顺序单调校验。
 *  先按工序名称判定，名称无法识别时才看内容——
 *  否则“下料（留粗加工余量）”“螺纹加工（镀前 6G）”会被内容里的关键词带偏。 */
function stageOf(step: RuleStep): number | null {
  return stageByName(step.step_name) ?? stageByName(step.step_content ?? '');
}

function stageByName(text: string): number | null {
  const t = text;
  if (/终检|成品检验|最终检验/.test(t)) return 7;
  if (SURFACE_STEP.test(t)) return 6;
  if (/去毛刺|倒角|清理/.test(t)) return 5;
  if (HEAT_STEP.test(t)) return 4;
  if (/螺纹|攻丝|钻孔|铣削|镗|拉削/.test(t)) return 4;
  if (/精加工|精车|精铣|磨削|珩磨/.test(t)) return 3;
  if (/粗加工|粗车|粗铣/.test(t)) return 2;
  if (/下料|锯切|切割/.test(t)) return 1;
  return null;
}

const EVALUATORS: Record<string, (ctx: RuleContext) => RuleOutcome> = {
  R01: (ctx) => {
    const v = ctx.drawing.drawing_version;
    if (!v) return WARN('图纸版本字段缺失，无法与 PDM 比对');
    return SKIP(`图纸版本为 ${v}；未接 PDM，无法判断是否为当前有效版本`);
  },

  R02: (ctx) => {
    const c = ctx.drawing.avg_confidence;
    if (c === null) return SKIP('没有识别置信度数据，无法评估图纸质量');
    if (c < thresholds.yellow) return WARN(`识别平均置信度 ${c.toFixed(3)}，低于 ${thresholds.yellow}，需重点复核小字号字段`);
    return SKIP(`识别平均置信度 ${c.toFixed(3)}；DPI/倾斜/缺页指标未采集，无法完整判定图纸质量`);
  },

  R03: (ctx) => {
    const unit = ctx.fields.get('unit_system');
    const scale = ctx.fields.get('scale');
    if (!unit) return WARN('单位制式未确认（metric/inch 为空）');
    if (!scale) return WARN(`单位已确认 ${unit}，但比例缺失`);
    return PASS(`单位 ${unit}，比例 ${scale}`);
  },

  R04: () =>
    SKIP('投影视角（第一/第三角）未纳入字段字典，需人工确认视图方向'),

  R05: (ctx) => {
    const m = ctx.fields.get('material');
    if (!m) return BLOCK('材料牌号缺失');
    if (/(6061|7075|2024|6082)/i.test(m) && !/(T4|T6|T651|O态|H\d{2})/i.test(m)) {
      return WARN(`铝合金牌号「${m}」缺少供货状态（如 T6）`);
    }
    return PASS(`材料 ${m}`);
  },

  R06: (ctx) => {
    const h = ctx.fields.get('heat_treatment');
    if (!h) return SKIP('图纸未要求热处理');
    const hasRange = /(HB|HRC|HV)\s*\d+/i.test(h) || /\d+\s*[-~～至]\s*\d+\s*(℃|度)/.test(h);
    if (!hasRange) return WARN(`热处理「${h}」缺少硬度或温度区间，无法检验`);
    return PASS(`热处理 ${h}`);
  },

  R07: () => SKIP('GD&T（形位公差符号/基准/最大实体）未结构化，需人工确认'),

  R08: (ctx) => {
    const r = ctx.fields.get('surface_roughness');
    if (!r) return SKIP('图纸未标表面粗糙度');
    if (!/(Ra|Rz)\s*[≤<]?\s*\d+(\.\d+)?/i.test(r)) return WARN(`粗糙度「${r}」无法解析为 Ra/Rz 数值`);
    return PASS(`${r}（格式可解析；未与标准做小数位比对）`);
  },

  R09: () => SKIP('孔数/均布/孔距未结构化，需人工按视图核对'),

  R10: (ctx) => {
    const withTol = ctx.dimensions.filter((d) => d.tolUpper !== null && d.tolLower !== null);
    if (withTol.length === 0) return SKIP('没有同时给出上下偏差的尺寸，无法校验偏差方向');
    const bad = withTol.filter((d) => Number(d.tolUpper) < Number(d.tolLower));
    if (bad.length > 0) {
      return BLOCK(
        `有 ${bad.length}/${withTol.length} 个尺寸上偏差小于下偏差：` +
          bad
            .slice(0, 3)
            .map((d) => `φ${d.nominal}（${d.tolUpper}/${d.tolLower}）`)
            .join('、')
      );
    }
    return PASS(`${withTol.length} 个带公差尺寸的偏差方向合法（未做尺寸链闭环求解）`);
  },

  R11: (ctx) => {
    const bands = ctx.dimensions
      .filter((d) => d.tolUpper !== null && d.tolLower !== null)
      .map((d) => ({ nominal: d.nominal, band: Number(d.tolUpper) - Number(d.tolLower) }))
      .filter((d) => d.band > 0);
    if (bands.length === 0) return SKIP('没有可用公差带，无法评估能力匹配');
    const tightest = bands.reduce((a, b) => (a.band <= b.band ? a : b));
    if (tightest.band < 0.02) {
      return WARN(
        `最紧公差带 ${tightest.band.toFixed(3)} mm（φ${tightest.nominal}）小于 0.02 mm，` +
          '需确认设备精度与量具（设备能力表暂未含定位精度）'
      );
    }
    return PASS(`最紧公差带 ${tightest.band.toFixed(3)} mm（φ${tightest.nominal}），在常规车削范围内`);
  },

  R12: (ctx) => {
    if (ctx.steps.length === 0) return BLOCK('工序卡没有工序');
    const assigned = ctx.steps.filter((s) => s.equipment);
    const missing = ctx.steps.length - assigned.length;
    const problems: string[] = [];
    for (const s of assigned) {
      const r = resolveEquipment(s.equipment);
      if (!r.known) problems.push(`${s.step_no}「${s.equipment}」不在设备清单内`);
      else if (r.machine && r.machine.status !== '可用') {
        problems.push(`${s.step_no}「${s.equipment}」状态为${r.machine.status}`);
      }
    }
    if (problems.length > 0) return BLOCK(`${problems.length} 道工序设备不可用：${problems.slice(0, 4).join('；')}`);
    if (missing > 0) return WARN(`${missing}/${ctx.steps.length} 道工序未指定设备`);
    return PASS(`${assigned.length}/${ctx.steps.length} 道工序设备均在可用清单内`);
  },

  R13: (ctx) => {
    if (ctx.steps.length === 0) return BLOCK('工序卡没有工序');
    const ranks = ctx.steps.map((s) => ({ step: s, rank: stageOf(s) }));
    const known = ranks.filter((r) => r.rank !== null) as { step: RuleStep; rank: number }[];
    const issues: string[] = [];
    for (let i = 1; i < known.length; i++) {
      if (known[i].rank < known[i - 1].rank) {
        issues.push(`${known[i - 1].step.step_no}「${known[i - 1].step.step_name}」之后出现 ${known[i].step.step_no}「${known[i].step.step_name}」`);
      }
    }
    if (known.length > 0 && known[0].rank !== 1) issues.push('首道工序不是下料');
    if (!ranks.some((r) => r.rank === 7)) issues.push('缺少终检');
    if (issues.length > 0) return WARN(issues.join('；'));
    return PASS('下料→粗加工→精加工→特征→去毛刺→表面处理→终检 顺序合法');
  },

  R14: (ctx) => {
    const st = ctx.fields.get('surface_treatment');
    if (!st) return SKIP('图纸未要求表面处理');
    if (!/喷|镀|氧化|钝化|发黑|涂|磷化|电泳/.test(st)) {
      return WARN(`表面处理「${st}」未写明工艺类型，工序与检验无法确定`);
    }
    return PASS(`表面处理 ${st}`);
  },

  R15: (ctx) => {
    const key = ctx.steps.filter((s) => /精加工|精车|精铣|磨削|螺纹|表面处理|终检/.test(s.step_name));
    if (key.length === 0) return SKIP('没有可识别的关键工序');
    const noInspect = key.filter((s) => !s.inspection_item && !s.inspection_method);
    const noFirst = key.filter((s) => s.inspection_item && s.first_article !== true);
    if (noInspect.length > 0) {
      return BLOCK(
        `${noInspect.length}/${key.length} 道关键工序没有检验项：${noInspect.map((s) => `${s.step_no} ${s.step_name}`).join('、')}`
      );
    }
    if (noFirst.length > 0) {
      return WARN(`${noFirst.length} 道关键工序未标首件检验：${noFirst.map((s) => s.step_no).join('、')}`);
    }
    return PASS(`${key.length} 道关键工序均有检验项且首件检验`);
  },

  R16: (ctx) => {
    if (ctx.quantity === null) return SKIP('数量/批量缺失，无法判断工时与批量是否匹配（不按 1 件默认）');
    const timed = ctx.steps.filter((s) => s.unit_time_min !== null || s.setup_time_min !== null);
    if (timed.length === 0) return SKIP('工序未填工时，无法判断');
    const bad = timed.filter(
      (s) => s.setup_time_min !== null && s.unit_time_min !== null && s.setup_time_min >= s.unit_time_min * ctx.quantity!
    );
    if (bad.length > 0) {
      return WARN(`${bad.length} 道工序准备工时 ≥ 单件工时×批量（${ctx.quantity} 件）：${bad.map((s) => s.step_no).join('、')}`);
    }
    return PASS(`按批量 ${ctx.quantity} 件核对，准备工时与单件工时关系合理`);
  },

  R17: (ctx) => {
    const st = ctx.fields.get('surface_treatment');
    if (!st) return SKIP('图纸未要求表面处理');
    const steps = findSteps(ctx, SURFACE_STEP);
    if (steps.length === 0) return BLOCK(`图纸要求「${st}」，但工序卡没有表面处理工序`);
    const s = steps[0];
    const problems: string[] = [];
    if (!s.equipment) problems.push('未指定外协或设备');
    else if (!/外协/.test(s.equipment)) problems.push(`设备为「${s.equipment}」，表面处理应标记外协`);
    const inspect = `${s.inspection_item ?? ''} ${s.inspection_method ?? ''}`;
    if (!SURFACE_INSPECT.test(inspect)) problems.push('缺少膜厚/外观检验项');
    if (problems.length > 0) return BLOCK(`表面处理工序 ${s.step_no}「${s.step_name}」${problems.join('；')}`);
    return PASS(`表面处理工序 ${s.step_no}：外协 + 膜厚/外观检验已配置`);
  },

  R18: (ctx) => {
    const ht = ctx.fields.get('heat_treatment');
    if (!ht) return SKIP('图纸未要求热处理');
    // 只写材料供货态（如「T6 固溶时效（材料供货态）」）时，零件是买来时就已经处理好，
    // 卡里没有可排的热处理工序，要求排工序反而是错的。
    if (/供货态|来料态|材料状态|随料/.test(ht)) {
      return PASS(`图纸标注「${ht}」属材料供货态，卡内不单列热处理工序`);
    }
    const steps = findSteps(ctx, HEAT_STEP);
    if (steps.length === 0) return BLOCK(`图纸要求「${ht}」，但工序卡没有热处理工序或外协安排`);
    const hasRange =
      /(HB|HRC|HV)\s*\d+/i.test(ht) || /\d+\s*[-~～至]\s*\d+\s*(℃|度)/.test(ht);
    if (!hasRange) return WARN(`热处理「${ht}」区间不完整（缺硬度或温度范围），工序 ${steps[0].step_no} 无法验收`);
    return PASS(`热处理工序 ${steps[0].step_no}，要求 ${ht}`);
  },

  /**
   * R19 关键尺寸公差完整性。
   *
   * 业务定调（依据见 docs/决策记录_四个业务口径.md）：
   *   缺公差**不阻断出草稿**，但也不能由我们猜一个值——那是把客户的活扛到自己身上。
   *   正确做法是把「这一档按什么公差执行」变成一条必须留痕的客户确认；
   *   同时把缺失率报出来，避免"公差正确率 100%"这种只看评过样本的漂亮数字。
   *
   * 判定只看两个可核实的事实：带上下偏差的尺寸占比、图面是否写了通用公差标准。
   */
  R19: (ctx) => {
    const total = ctx.dimensions.length;
    if (total === 0) return SKIP('没有结构化尺寸，无法评估公差完整性');
    const withTol = ctx.dimensions.filter(
      (d) => d.tolUpper !== null && d.tolLower !== null
    ).length;
    const std = (ctx.fields.get('general_tolerance') ?? '').trim();
    const ratio = withTol / total;

    if (withTol === 0) {
      return WARN(
        `${total} 个尺寸全部没有上下偏差` +
          (std ? `，图面写明通用公差「${std}」` : '，图面也没有通用公差标准') +
          '；按一般公差加工须由客户书面确认等级（ISO 2768-m ≈ GB/T 1804-m），关键配合面/密封面必须补标'
      );
    }
    if (ratio < 0.3 && !std) {
      return WARN(
        `仅 ${withTol}/${total} 个尺寸带上下偏差，且未写通用公差标准；` +
          '其余尺寸只能按 ISO 2768-m 默认，需客户书面确认，配合面/密封面/螺纹须逐项补标'
      );
    }
    return PASS(
      `${withTol}/${total} 个尺寸带上下偏差` + (std ? `，通用公差「${std}」` : '，余量按默认等级')
    );
  },

  /**
   * R20 工序重复与编号唯一性。
   *
   * 起因：40Cr 那批卡出现两道都叫「热处理（外协）」（step_no 10 与 50），
   * 规则集原来一条都没拦，只能靠审核员肉眼发现。
   * 热处理出现两次本身不算错（调质 + 去应力很常见），所以分三档：
   *   同 step_no 重复            → BLOCK（编号必须唯一，JB/T 9165.2）
   *   同 step_name 且内容相同/空 → BLOCK（就是重排了一遍）
   *   同 step_name 但内容不同    → WARN（要求把两道写成不同名称，否则卡上看不出区别）
   */
  R20: (ctx) => {
    if (ctx.steps.length === 0) return SKIP('工序卡没有工序，无需查重');
    const rep = analyzeDuplicateSteps(
      ctx.steps.map((s) => ({ step_no: s.step_no, step_name: s.step_name, step_content: s.step_content }))
    );
    if (rep.blocks.length > 0) return BLOCK(rep.blocks.join('；'));
    if (rep.warns.length > 0) return WARN(rep.warns.join('；'));
    return PASS(`${ctx.steps.length} 道工序的工序号互不重复、无同名重排`);
  },
};

export interface RuleItem {
  ruleCode: string;
  name: string;
  category: string;
  severity: 'block' | 'warn' | 'info';
  status: RuleStatus;
  detail: string;
  message: string;
  hint: string;
  source: string;
}

export function evaluateRules(ctx: RuleContext): RuleItem[] {
  return RULE_META.map((m) => {
    const fn = EVALUATORS[m.code];
    const outcome = fn
      ? fn(ctx)
      : { status: 'SKIP' as RuleStatus, detail: '规则已登记但判定逻辑未实现' };
    return {
      ruleCode: m.code,
      name: m.name,
      category: m.category,
      severity: m.severity,
      status: outcome.status,
      detail: outcome.detail,
      message: m.message,
      hint: m.hint,
      source: m.source,
    };
  });
}
