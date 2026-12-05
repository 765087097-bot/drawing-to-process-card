import type { RuleItem } from './rules';

/**
 * 澄清清单：把规则校验里“缺东西”的项翻译成可以直接发给客户的问题。
 *
 * 为什么区分客户/内部：
 *   R04 投影视角、R07 GD&T 是图纸信息缺失，要问客户；
 *   R01 未接 PDM、R11 设备精度未录、R15 检验项缺失是我们自己的事，
 *   混在一张清单里发给客户既不专业，也会让对方觉得我们没看明白图。
 */

export type ClarifyAudience = 'customer' | 'internal';

export interface ClarifyQuestion {
  code: string;
  name: string;
  status: string;
  audience: ClarifyAudience;
  question: string;
  /** 规则给出的具体依据，说明“为什么问” */
  why: string;
}

interface Template {
  audience: ClarifyAudience;
  question: string;
}

const TEMPLATES: Record<string, Template> = {
  R01: {
    audience: 'customer',
    question: '请确认本次生产使用的是图纸的最新有效版本，并告知是否有更新版本待发布。',
  },
  R02: {
    audience: 'customer',
    question: '当前文件为扫描/图片件。请提供矢量 PDF，或重新扫描清晰版本（建议 ≥300 DPI、无倾斜）。',
  },
  R03: {
    audience: 'customer',
    question: '请确认图纸的单位制式（公制/英制）与比例；若按公制默认，请书面确认。',
  },
  R04: {
    audience: 'customer',
    question: '请确认投影视角为第一角还是第三角，或提供带视角符号的完整图框。',
  },
  R05: {
    audience: 'customer',
    question: '图纸未给出材料牌号，请补充材料及供货状态（例如 6061-T6、SUS304L）。',
  },
  R06: {
    audience: 'customer',
    question: '热处理要求缺少可验收的硬度或温度区间，请补充具体数值范围。',
  },
  R07: {
    audience: 'customer',
    question: '请提供或确认形位公差（GD&T）要求：基准、公差符号及最大实体条件。',
  },
  R08: {
    audience: 'customer',
    question: '表面粗糙度标注无法解析为 Ra/Rz 数值，请确认具体数值与取样长度。',
  },
  R09: {
    audience: 'customer',
    question: '请确认孔数、孔径、孔距及均布要求（当前图纸的孔系信息无法结构化识别）。',
  },
  R10: {
    audience: 'customer',
    question: '关键尺寸缺少上下偏差，请补充公差，或书面确认按一般公差标准执行。',
  },
  R14: {
    audience: 'customer',
    question: '表面处理只写了工艺名称，请确认具体类型（镀锌/氧化/钝化等）及膜厚要求。',
  },
  R16: {
    audience: 'customer',
    question: '请提供本批订单数量，用于核对工时、准备工时与批量是否匹配。',
  },
  R11: {
    audience: 'internal',
    question: '设备能力表未含定位精度。请工艺/设备确认最紧公差带能否稳定加工，必要时调整工序或设备。',
  },
  R12: {
    audience: 'internal',
    question: '请确认设备可用性与工序设备分配；清单外或保养/故障设备不能直接排产。',
  },
  R13: {
    audience: 'internal',
    question: '请复核工序顺序是否完整（下料→粗加工→精加工→特征→去毛刺→表面处理→终检）。',
  },
  R15: {
    audience: 'internal',
    question: '关键工序缺少检验项或首件检验，请在工序卡中补齐检验方法与频次。',
  },
  R19: {
    audience: 'customer',
    question:
      '本图有尺寸未标上下偏差。请书面确认：① 未注公差按哪一等级执行（如 ISO 2768-m / GB/T 1804-m）；' +
      '② 配合面、密封面、螺纹等关键特征是否需要更严的公差并补标。',
  },
};

/** 只翻译有问题的项（BLOCK / WARN / SKIP），PASS 不进清单 */
export function buildClarifications(items: RuleItem[]): ClarifyQuestion[] {
  return items
    .filter((i) => i.status !== 'PASS' && TEMPLATES[i.ruleCode])
    .map((i) => ({
      code: i.ruleCode,
      name: i.name,
      status: i.status,
      audience: TEMPLATES[i.ruleCode].audience,
      question: TEMPLATES[i.ruleCode].question,
      why: i.detail,
    }));
}

/** 导出为可直接粘贴到邮件/IM 的纯文本 */
export function clarificationsToText(
  customer: ClarifyQuestion[],
  internal: ClarifyQuestion[],
  drawingNo: string | null
): string {
  const line = (q: ClarifyQuestion, idx: number) =>
    `${idx + 1}. ${q.question}\n   （依据 ${q.code} ${q.name}：${q.why}）`;
  const parts = [`图纸 ${drawingNo ?? '—'} 澄清清单`, ''];
  parts.push(customer.length ? '【需向客户确认】' : '【需向客户确认】无');
  customer.forEach((q, i) => parts.push(line(q, i)));
  parts.push('', internal.length ? '【内部待办】' : '【内部待办】无');
  internal.forEach((q, i) => parts.push(line(q, i)));
  return parts.join('\n');
}
