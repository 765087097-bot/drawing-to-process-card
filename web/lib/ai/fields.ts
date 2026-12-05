/**
 * 字段字典：全站唯一的"图纸该抽哪些字段"的定义。
 *
 * 为什么用配置而不是散落在 prompt 与页面里的字符串：
 *   同一个字段要同时服务于「抽取 prompt」「核对页表格」「规则校验」「导出模板」，
 *   四处各写一份必然漂移。这里定义一次，其它地方都从 FIELD_SPECS 取。
 *
 * 关于 isKey（K1 关键字段）：
 *   判断标准只有一条——这个字段错了，会不会导致「工序链缺失 / 设备选错 / 检验漏项」。
 *   会，就必须由人确认，不看 AI 置信度多高（置信度 ≠ 可信度：SUS304L→SUS304 模型能给出 0.72，
 *   但对工艺来说这是两种材料）。
 *   按用户决定，热处理、表面处理不列入 K1，靠规则 R17/R18 补偿（工序与检验项必须联动出现）。
 */

export type ValueType = 'text' | 'number' | 'dimension' | 'enum' | 'date';

export interface FieldSpec {
  key: string;
  label: string;
  valueType: ValueType;
  /** K1：永不允许自动放行 */
  isKey?: boolean;
  /** 写进 prompt 的抽取提示 */
  hint: string;
}

export const FIELD_SPECS: FieldSpec[] = [
  {
    key: 'drawing_no',
    label: '图号/零件号',
    valueType: 'text',
    hint: '标题栏里的图号或零件号，逐字符照抄，如 RJ-M36 Insert、FW-2025-0012。标题栏只有零件名称/零件代号时，照抄零件代号。',
  },
  {
    key: 'part_name',
    label: '零件名称',
    valueType: 'text',
    hint: '中文或英文零件名称，如 插入件 / INSERT。',
  },
  {
    key: 'drawing_version',
    label: '图纸版本',
    valueType: 'text',
    isKey: true,
    hint: '版本号 / 版次 / 日期，如 A、B、v2、2025-10-21。找不到填 null，不要猜当前版本。',
  },
  {
    key: 'material',
    label: '材料牌号',
    valueType: 'text',
    isKey: true,
    hint: '必须与图上文字逐字符一致，包含状态后缀（T6、T651、H32、固溶等）。不得补全或简化。',
  },
  {
    key: 'material_standard',
    label: '材料标准',
    valueType: 'text',
    hint: '如 ISO 683-2、DIN 13-1、ASTM A564、GB/T 1220。没有就 null。',
  },
  {
    key: 'heat_treatment',
    label: '热处理',
    valueType: 'text',
    hint: '如 调质、淬火+回火、固溶处理、HB220-250。图上给的区间必须原样保留，不得只写 HB220 或 HB250。',
  },
  {
    key: 'surface_treatment',
    label: '表面处理',
    valueType: 'text',
    hint: '如 发黑、阳极氧化、钝化、镀锌、喷砂。没有就 null，不要默认"不处理"。',
  },
  {
    key: 'surface_roughness',
    label: '表面粗糙度',
    valueType: 'text',
    isKey: true,
    hint: 'Ra 数值与单位，如 Ra1.6、Ra 3.2 μm。多处出现时取最严的一处，并在 raw 里保留原文。',
  },
  {
    key: 'thread',
    label: '螺纹/连接规格',
    valueType: 'text',
    isKey: true,
    hint: '写完整规格，含螺距与公差带，如 M36×4-6H、M8×1.25。只写 M36 视为不完整。',
  },
  {
    key: 'quantity',
    label: '数量/批量',
    valueType: 'number',
    isKey: true,
    hint: '图中 QTY / 数量 / 明细栏给出的数量。没有就 null——绝对不得默认填 1。',
  },
  {
    key: 'unit_system',
    label: '单位制式',
    valueType: 'enum',
    isKey: true,
    hint: '仅接受 metric 或 inch。标题栏写 DIMENSIONS IN mm / 未注单位 mm 判 metric；INCH 判 inch；没写就 null。',
  },
  {
    key: 'general_tolerance',
    label: '通用公差标准',
    valueType: 'text',
    hint: '如 ISO 2768-mK、GB/T 1804-m、ASME Y14.5。没有就 null。',
  },
  {
    key: 'hardness',
    label: '硬度要求',
    valueType: 'text',
    hint: '如 HB220-250、HRC 58-62。区间原样保留；没有就 null。',
  },
  {
    key: 'weight',
    label: '重量',
    valueType: 'text',
    hint: '如 0.85 kg。没有就 null。',
  },
  {
    key: 'scale',
    label: '比例',
    valueType: 'text',
    hint: '如 1:1、2:1。没有就 null。',
  },
  {
    key: 'sheet_size',
    label: '图幅',
    valueType: 'text',
    hint: 'A0 / A1 / A2 / A3 / A4。没有就 null。',
  },
  {
    key: 'notes',
    label: '技术要求',
    valueType: 'text',
    hint: '图纸上的技术要求条目，按 1./2./3. 顺序拼成一段，不要改写措辞。没有就 null。',
  },
];

export const DIMENSION_LABEL = '尺寸与公差';
export const MAX_DIMENSIONS = 40;

/** 单次抽取最多送给模型的字符数：控制成本与延迟，超出时丢弃置信度最低的文本块 */
export const MAX_PROMPT_CHARS = 14000;

export interface OcrBlock {
  text: string;
  bbox: number[]; // [x0, y0, x1, y1]，图片像素或 PDF 点
  conf: number | null;
}

export interface OcrPage {
  page_no: number;
  width: number;
  height: number;
  source: string;
  blocks: OcrBlock[];
}

/**
 * 把 OCR 结果压成 prompt 里的带行号文本。
 * 行号让模型能引用"第几行"，但 bbox 不放进 prompt——坐标由服务端回填，
 * 让模型输出坐标只会引入编造，而无法验证。
 */
export function ocrToPromptText(pages: OcrPage[]): { text: string; dropped: number } {
  const lines: { page: number; no: number; text: string; conf: number }[] = [];
  for (const p of pages) {
    p.blocks.forEach((b, i) => {
      const t = b.text.trim();
      if (!t) return;
      lines.push({ page: p.page_no, no: i + 1, text: t, conf: b.conf ?? 1 });
    });
  }

  const build = (ls: typeof lines) =>
    ls.map((l) => `[p${l.page}:L${l.no}] ${l.text}`).join('\n');

  let text = build(lines);
  let dropped = 0;
  if (text.length > MAX_PROMPT_CHARS) {
    // 先丢置信度最低的行，但保留"像标题栏/技术要求"的短行（通常字母数字混合且长度>6）
    let kept = [...lines];
    const order = [...lines].sort((a, b) => a.conf - b.conf);
    let budget = text.length;
    for (const l of order) {
      if (budget <= MAX_PROMPT_CHARS) break;
      const idx = kept.indexOf(l);
      if (idx >= 0 && kept.length > 40) {
        kept.splice(idx, 1);
        budget -= l.text.length + 12;
        dropped++;
      }
    }
    text = build(kept);
  }
  return { text, dropped };
}

/** 第二遍只抽尺寸：第一遍模型常只挑带公差的尺寸，单列一遍能把无公差尺寸补回来 */
export function buildDimensionPrompt(text: string): string {
  return `下面是同一张图纸的 OCR 文本，每行格式为 [页码:行号] 文本内容。请只抽取尺寸。

【要求】
1. 抽取图上所有作为加工要求标注的尺寸，包括没有公差的定位/外形尺寸；
2. 排除参考尺寸（带括号）、理论尺寸（方框）、TYP 重复标注的副本、工艺附注，以及零件序号/位号、日期、页码、形位公差框里的数值；
3. "25x Ø50"这类重复标注只记一条，nominal 取单件值 50，raw 写原文；
4. 图上小数逗号（45,9）统一输出半角点号（45.9）；未标公差时 tol_upper/tol_lower 都为 null；
5. 局部放大视图（DETAIL）里的尺寸同样是加工要求，必须抽取；
6. 最多 ${MAX_DIMENSIONS} 条；文本里没有的尺寸不得编造。

【输出格式】只输出一个 JSON 对象，不要 markdown 代码块，不要解释：
{"dimensions":[{"nominal":数值,"tol_upper":数值或null,"tol_lower":数值或null,"unit":"mm"或"inch"或null,"raw":"原文","confidence":0到1,"page":页码}]}

【OCR 文本】
${text}`;
}

/** 构造抽取 prompt。system 与 user 分开，便于后续换模型时只改 user */
export function buildExtractPrompt(args: {
  fileName: string;
  drawingNoHint?: string;
  pageCount: number;
  pageSources: string[];
  text: string;
  dropped: number;
}): string {
  const specLines = FIELD_SPECS.map(
    (f) =>
      `- ${f.key}（${f.label}${f.isKey ? '，关键字段' : ''}）：${f.hint}`
  ).join('\n');

  return `下面是客户机械图纸的 OCR 文本，每行格式为 [页码:行号] 文本内容。

【抽取字段】
${specLines}
- dimensions（尺寸与公差）：抽取图上**所有作为加工要求标注的尺寸**，包括没有公差的定位/外形尺寸；每种独立标注一条，最多 ${MAX_DIMENSIONS} 条。
  排除：参考尺寸（带括号）、理论尺寸（方框）、TYP 重复标注的副本（只保留首次出现）、工艺附注。
  "25x Ø50"这类重复标注只记一条，raw 写原文，nominal 取单件值 50。
  图上用小数逗号（45,9）时，nominal/公差一律输出半角点号（45.9）。

【输出格式】只输出一个 JSON 对象，不要 markdown 代码块，不要任何解释：
{
  "字段键": {"value": "规范化值或 null", "raw": "图上原文或 null", "confidence": 0到1的小数或null, "page": 页码或null},
  ...
  "dimensions": [{"nominal": 数值, "tol_upper": 数值或null, "tol_lower": 数值或null,
                  "unit": "mm"或"inch"或null, "raw": "原文", "confidence": 0到1, "page": 页码}]
}

【硬性规则，违反即视为错误输出】
1. 只能从上面的 OCR 文本里取值。文本里没有的，value 必须为 null，confidence 必须为 null。
2. 禁止用常识补全或修正：
   - SUS304L 不得写成 SUS304，6061 不得补成 6061-T6；
   - 图纸写 M36 不得自行补成 M36×4；
   - 硬度区间 HB220-250 不得改成单个值。
3. 公差拆分：φ150 +0/-0.04 → nominal=150, tol_upper=0, tol_lower=-0.04；±0.1 → tol_upper=0.1, tol_lower=-0.1；未标公差 → 两者都为 null。
4. 数量缺失时不得默认 1；单位制式缺失时不得默认 metric。
5. confidence 表示"该值在文本中有多确定"（原文清晰且唯一匹配给高分；被截断、多个候选、靠语境猜的给低分），
   不要因为字段重要就调高；完全没找到就给 null。
6. 同一个字段图上有多个不同值时，取主视图/标题栏的权威值，并在 raw 里保留原文。

【本次文件】${args.fileName}，共 ${args.pageCount} 页，识别方式：${args.pageSources.join(' + ') || '未知'}
${args.drawingNoHint ? `【已知图号提示，仅供定位，不得作为抽取结果直接使用】${args.drawingNoHint}\n` : ''}${args.dropped > 0 ? `【注意】文本过长，已省略 ${args.dropped} 个低置信度文本块，缺失字段请按规则填 null。\n` : ''}
【OCR 文本开始】
${args.text}
【OCR 文本结束】`;
}
