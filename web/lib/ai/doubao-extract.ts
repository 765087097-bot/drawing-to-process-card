import { FIELD_SPECS, MAX_DIMENSIONS, type FieldSpec } from '@/lib/ai/fields';
import { toPixelBox } from '@/lib/ai/image-size';

/**
 * 豆包视觉抽取：把「整张图」直接交给 VLM，产出与 OCR+规则链路完全同构的字段行。
 *
 * 设计原则（对齐 docs/评测口径_v2_指标定义.md）：
 *   1. 模型只准抄图上的字，缺就 null，禁止常识补全；confidence 表示"图上有多确定"。
 *   2. 每个字段都给 raw（图上原文），人工核对时能一眼比对，不用再去翻图。
 *   3. 输出行结构与 drawing_fields 一一对应，落库后所有旧页面（核对/出卡/签审）零改动可用。
 */

export interface DoubaoFieldValue {
  value: string | null;
  raw?: string | null;
  confidence?: number | null;
  page?: number | null;
  unit?: string | null;
  /** 相对坐标 0~1000：[x1,y1,x2,y2]，模型不确定时为 null */
  bbox?: number[] | null;
}

export interface DoubaoDimension {
  nominal: number;
  tol_upper?: number | null;
  tol_lower?: number | null;
  unit?: string | null;
  raw?: string | null;
  confidence?: number | null;
  page?: number | null;
  bbox?: number[] | null;
}

export interface DoubaoPayload {
  fields: Record<string, DoubaoFieldValue>;
  dimensions: DoubaoDimension[];
}

export interface FieldRowLike {
  seq: number;
  field_key: string;
  field_label: string;
  field_value: string | null;
  raw_text: string | null;
  value_type: string;
  value_num: number | null;
  tol_upper: number | null;
  tol_lower: number | null;
  unit: string | null;
  is_key_field: boolean;
  confidence: number | null;
  page_no: number;
  bbox: number[] | null;
  review_note: string | null;
}

const SPEC_BY_KEY = new Map(FIELD_SPECS.map((s) => [s.key, s]));

function specLines(): string {
  return FIELD_SPECS.map(
    (f) =>
      `- "${f.key}"（${f.label}${f.isKey ? '，关键字段' : ''}）：${f.hint}`
  ).join('\n');
}

/** 视觉版 prompt：比 OCR 版多两条——先认版式再认字；找不到就说 null，不许按常识补 */
export function buildVisionPrompt(args: { fileName: string; drawingNoHint?: string | null; pageCount: number }): string {
  return `这是一张客户机械零件图纸${args.pageCount > 1 ? `（共 ${args.pageCount} 页，先只看第 1 页）` : ''}。请直接看图抽取字段，不要依赖任何外部知识。

【第一步：先认版式】
- 找出标题栏（通常在右下/右侧竖排/底部通栏），从里面读图号、零件名称、材料、版本、比例、数量、图幅。
- 找出技术要求区（常在图左/图顶/图底），逐条照抄，保留 1./2./3. 编号与标点。
- 找出主视图、剖视图（A-A）、局部放大图；尺寸标注可能用引线引到视图外，也可能写在孔内。

【第二步：抽字段】
${specLines()}
- "dimensions"（尺寸与公差）：抽取图上所有作为加工要求标注的尺寸（含无公差的定位/外形尺寸），每种独立一条，最多 ${MAX_DIMENSIONS} 条。
  排除：参考尺寸（带括号）、理论尺寸（方框）、TYP 重复副本、零件序号/位号、日期、页码。
  "4×φ9"、"4-φ9" 都按「4 个 φ9 孔」理解；孔标注里的 φ9 算 dimensions 一条，不要算成外径/内孔。

【硬性规则，违反即算错】
1. 只能抄图上的字：图上没有的字段，value 必须 null，confidence 必须 null。
2. 禁止补全：SUS304L 不许写成 SUS304；6061 不许补成 6061-T6；M36 不许补成 M36×4；HB220-250 不许写成单值。
3. 公差拆分：φ150 +0/-0.04 → nominal=150, tol_upper=0, tol_lower=-0.04；±0.1 → 0.1 / -0.1；未标 → 都为 null。
4. 数量缺失不得默认 1；单位制式缺失不得默认 metric。
5. 密封面：只有在图上写了 "RF 2" / "FF" / "密封面" 时才填；只靠凸台几何判断的，value 写 "RF 2" 并在 raw 里注明"由图面凸台判断"，confidence 给 0.6 以下——这是给人工重点复核的信号，不是结论。
6. confidence：原文清晰唯一 → 0.85~0.95；被线压/模糊/多候选 → 0.5~0.7；靠语境猜 → ≤0.4；没有 → null。
7. bbox：给这个字段「字所在的那一小块」的位置，用归一化坐标 [x1, y1, x2, y2]，取值 0~1000，原点在图片左上角，不看像素实际大小。
   - 框要贴紧那一行字或那个标注，不要把整张图、整个标题栏框进来；四点顺序必须是 左上 → 右下。
   - 尺寸类请框住该尺寸标注本身（含公差），不要框到零件轮廓。
   - 你如果不确定它在哪、或这个值是靠推断来的，bbox 就写 null。**宁可没有框，也不许编坐标**——坐标错了比没有更坏。

【输出】只输出一个 JSON 对象，不要 markdown、不要解释：
{
  "fields": {
    "drawing_no": {"value": "...", "raw": "...", "confidence": 0.9, "page": 1, "bbox": [820, 40, 960, 80]},
    ...其余字段同 key...
  },
  "dimensions": [
    {"nominal": 150, "tol_upper": 0, "tol_lower": -0.04, "unit": "mm", "raw": "φ150 +0/-0.04", "confidence": 0.9, "page": 1, "bbox": [430, 300, 520, 336]}
  ]
}

【本次文件】${args.fileName}${args.drawingNoHint ? `\n【已知图号提示，仅供定位，不得直接当结果】${args.drawingNoHint}` : ''}`;
}

function toNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const s = v.replace(/[，,]/g, '.').replace(/[^\d.+-]/g, '');
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function toText(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s.length ? s : null;
}

function clampConf(v: unknown): number | null {
  const n = toNum(v);
  if (n === null) return null;
  return Math.min(1, Math.max(0, n));
}

/** 归一化 bbox：只接受 4 个数、都在 0~1000、且宽高非零；其余一律 null */
function toBbox(v: unknown): number[] | null {
  if (!Array.isArray(v) || v.length !== 4) return null;
  const nums = v.map((x) => toNum(x));
  if (nums.some((n) => n === null)) return null;
  const [x1, y1, x2, y2] = nums as number[];
  if ([x1, y1, x2, y2].some((n) => n < 0 || n > 1000)) return null;
  if (x2 - x1 <= 0 || y2 - y1 <= 0) return null;
  return [Math.round(x1), Math.round(y1), Math.round(x2), Math.round(y2)];
}

function fmtDimension(d: DoubaoDimension): string {
  const n = Number(d.nominal);
  const base = Number.isInteger(n) ? String(n) : String(n);
  const u = d.tol_upper;
  const l = d.tol_lower;
  if (u === null || u === undefined || l === null || l === undefined) return `φ${base}`;
  if (Math.abs(Number(u) + Number(l)) < 1e-9 && Number(u) !== 0) return `φ${base}±${Math.abs(Number(u))}`;
  return `φ${base} ${Number(u) >= 0 ? '+' : ''}${u}/${Number(l) >= 0 ? '+' : ''}${l}`;
}

function coerceByType(spec: FieldSpec | undefined, value: string | null): { value: string | null; num: number | null } {
  if (!spec) return { value, num: null };
  if (spec.valueType === 'number' || spec.valueType === 'dimension') {
    const num = toNum(value);
    return { value, num };
  }
  if (spec.key === 'unit_system' && value) {
    const v = value.toLowerCase();
    if (/inch|英寸/.test(v)) return { value: 'inch', num: null };
    if (/metric|mm|毫米/.test(v)) return { value: 'metric', num: null };
  }
  return { value, num: null };
}

export function parseDoubaoJson(content: string): DoubaoPayload {
  let text = content.trim();
  // 少数情况下模型会包一层 ```json
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    const s = text.indexOf('{');
    const e = text.lastIndexOf('}');
    if (s >= 0 && e > s) {
      try {
        obj = JSON.parse(text.slice(s, e + 1));
      } catch {
        throw new Error('豆包返回内容不是可解析的 JSON');
      }
    } else {
      throw new Error('豆包返回内容不是可解析的 JSON');
    }
  }
  const o = obj as Record<string, unknown>;
  // 兼容两种形态：{fields:{...}} 或直接把字段摊平在顶层
  const rawFields = (o.fields ?? o) as Record<string, unknown>;
  const fields: Record<string, DoubaoFieldValue> = {};
  for (const spec of FIELD_SPECS) {
    const v = rawFields?.[spec.key] as unknown;
    if (v === undefined) continue;
    if (v && typeof v === 'object' && 'value' in (v as Record<string, unknown>)) {
      const r = v as Record<string, unknown>;
      fields[spec.key] = {
        value: toText(r.value),
        raw: toText(r.raw),
        confidence: clampConf(r.confidence),
        page: toNum(r.page),
        unit: toText(r.unit),
        bbox: toBbox(r.bbox),
      };
    } else {
      fields[spec.key] = { value: toText(v), raw: null, confidence: null, page: null, bbox: null };
    }
  }
  // 尺寸数组的位置不固定：实测同一个模型 3 次调用里有 2 次把 dimensions 塞进 fields 里，
  // 只读顶层 o.dimensions 会静默丢光整张图的尺寸（字段全对、尺寸条数 0，最容易被当成"图上没标"）。
  const dimKeys = ['dimensions', '尺寸与公差', '尺寸', 'dimension'];
  const pickDims = (src: Record<string, unknown> | undefined): Record<string, unknown>[] => {
    if (!src) return [];
    for (const k of dimKeys) {
      const v = src[k];
      if (Array.isArray(v)) return v as Record<string, unknown>[];
    }
    return [];
  };
  const topDims = pickDims(o);
  const dimsRaw = topDims.length > 0 ? topDims : pickDims(rawFields);
  const dimensions: DoubaoDimension[] = dimsRaw
    .map((d) => ({
      nominal: toNum(d.nominal) ?? NaN,
      tol_upper: toNum(d.tol_upper),
      tol_lower: toNum(d.tol_lower),
      unit: toText(d.unit),
      raw: toText(d.raw),
      confidence: clampConf(d.confidence),
      page: toNum(d.page),
      bbox: toBbox(d.bbox),
    }))
    .filter((d) => Number.isFinite(d.nominal))
    .slice(0, MAX_DIMENSIONS);

  return { fields, dimensions };
}

export function toFieldRows(
  payload: DoubaoPayload,
  size?: { width: number; height: number } | null,
  sourceLabel = '豆包视觉直读'
): FieldRowLike[] {
  const rows: FieldRowLike[] = [];
  let seq = 0;
  // 模型给的是 0~1000 相对坐标；落库要像素坐标，抽屉才放得准
  const box = (b?: number[] | null) => (size ? toPixelBox(b ?? null, size) : null);

  for (const spec of FIELD_SPECS) {
    const v = payload.fields[spec.key];
    if (!v || (v.value === null && (v.raw ?? null) === null)) continue;
    const { value, num } = coerceByType(spec, v.value);
    seq += 1;
    rows.push({
      seq,
      field_key: spec.key,
      field_label: spec.label,
      field_value: value,
      raw_text: v.raw ?? null,
      value_type: spec.valueType,
      value_num: num,
      tol_upper: null,
      tol_lower: null,
      unit: v.unit ?? (spec.valueType === 'dimension' ? 'mm' : null),
      is_key_field: Boolean(spec.isKey),
      confidence: v.confidence ?? null,
      page_no: v.page && v.page > 0 ? Math.round(v.page) : 1,
      bbox: box(v.bbox),
      review_note: sourceLabel,
    });
  }

  payload.dimensions.forEach((d) => {
    seq += 1;
    rows.push({
      seq,
      field_key: 'dimension',
      field_label: '尺寸与公差',
      field_value: fmtDimension(d),
      raw_text: d.raw ?? null,
      value_type: 'dimension',
      value_num: d.nominal,
      tol_upper: d.tol_upper ?? null,
      tol_lower: d.tol_lower ?? null,
      unit: d.unit ?? 'mm',
      is_key_field: false,
      confidence: d.confidence ?? null,
      page_no: d.page && d.page > 0 ? Math.round(d.page) : 1,
      bbox: box(d.bbox),
      review_note: sourceLabel,
    });
  });

  return rows;
}

/** 抽取长表：跟 batch_eval.py 的预测长表同构，可直接喂评分器/Excel */
export const LONG_TABLE_HEADER = [
  '图号',
  '字段键',
  '字段',
  '值',
  '数值',
  '上偏差',
  '下偏差',
  '单位',
  '置信度',
  '依据来源',
  '原文',
] as const;

export function toLongRows(drawingNo: string, rows: FieldRowLike[], source: string) {
  return rows.map((r) => ({
    图号: drawingNo,
    字段键: r.field_key,
    字段: r.field_label,
    值: r.field_value ?? '',
    数值: r.value_num ?? '',
    上偏差: r.tol_upper ?? '',
    下偏差: r.tol_lower ?? '',
    单位: r.unit ?? '',
    置信度: r.confidence ?? '',
    依据来源: source,
    原文: r.raw_text ?? '',
  }));
}

export function toCsv(rows: Record<string, unknown>[]): string {
  const header = LONG_TABLE_HEADER as readonly string[];
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [header.join(',')];
  for (const r of rows) lines.push(header.map((h) => esc(r[h])).join(','));
  // Excel 打开中文 CSV 需要 BOM
  return '\ufeff' + lines.join('\n');
}
