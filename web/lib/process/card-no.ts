import { opt } from '@/lib/env';

/**
 * 工序卡编号。
 *
 * 依据 JB/T 9166—1998《工艺文件编号方法》第 4 章：
 *   编号 = 工艺文件特征号 + 登记顺序号，中间用一字线分隔；
 *   特征号 = 工艺文件类型代号（2 位） + 工艺方法代号（2 位）；各企业可自行选定代号值。
 *   同一编号只能授予一份工艺文件；登记顺序号按特征号连续编，作废号不重新启用。
 *
 * 所以"客户代码 + 年份 + 流水"这种自创结构其实不合标准：
 *   客户信息应该落在图纸号/订单号上，而不是塞进工艺文件编号。
 *   标准留的口子是"产品代号（型号）+ 特征号 + 订单号"那一种形式，
 *   要不要采用取决于企业有没有稳定的产品型号体系——紧固件按客户图号生产，通常没有。
 *
 * 现实约束：类型代号/方法代号的具体取值在标准附录 A 里，
 * 必须由企业文控确认后填环境变量，代码不能替客户拍板。
 * 因此：
 *   - 配了 CARD_TYPE_CODE + CARD_METHOD_CODE（各 2 位数字）→ 走标准格式 `TTMM-0001`；
 *   - 没配 → 保留原有 `FW-<图号族>-GK-001`，并在生成响应里给出提示，不静默改变历史编号。
 */

export interface CardNoScheme {
  mode: 'jb9166' | 'legacy';
  /** 前缀（含分隔符） */
  prefix: (drawingNo: string | null, partName: string | null) => string;
  /** 流水号位数 */
  width: number;
  /** 给前端/日志看的一句话 */
  note: string;
}

const TWO_DIGITS = /^\d{2}$/;

function legacyCode(drawingNo: string | null, partName: string | null): string {
  const raw = (drawingNo ?? partName ?? 'UNKNOWN').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return (raw.slice(0, 14) || 'UNKNOWN');
}

export function cardNoScheme(): CardNoScheme {
  const type = opt('CARD_TYPE_CODE', '').trim();
  const method = opt('CARD_METHOD_CODE', '').trim();

  if (TWO_DIGITS.test(type) && TWO_DIGITS.test(method)) {
    const head = `${type}${method}`;
    return {
      mode: 'jb9166',
      // 标准格式里编号不带图号，登记顺序号按特征号全局连续
      prefix: () => `${head}-`,
      width: 4,
      note: `按 JB/T 9166 编号：特征号 ${head}（类型 ${type} / 方法 ${method}）+ 登记顺序号`,
    };
  }

  return {
    mode: 'legacy',
    prefix: (drawingNo, partName) => `FW-${legacyCode(drawingNo, partName)}-GK-`,
    width: 3,
    note:
      '未配置 CARD_TYPE_CODE / CARD_METHOD_CODE，暂用 FW-<图号族>-GK-<流水>。' +
      '正式编号应执行 JB/T 9166：特征号=2 位类型代号+2 位方法代号，登记顺序号按特征号连续，需文控确认代号值后填入环境变量。',
  };
}
