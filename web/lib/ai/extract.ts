import {
  FIELD_SPECS,
  DIMENSION_LABEL,
  MAX_DIMENSIONS,
  type FieldSpec,
  type OcrPage,
} from '@/lib/ai/fields';

/**
 * 把模型返回的 JSON 变成可直接入库的 drawing_fields 行。
 *
 * 这一层是"防幻觉"的最后一道硬约束，放在服务端而不是 prompt 里：
 *   prompt 只是请求，模型可能不遵守；后处理才是保证。
 *
 * 三条硬规则：
 *   1. 只保留字典里定义的字段，模型自造的键一律丢弃；
 *   2. 值必须在 OCR 文本块里找得到证据，找不到的一律把置信度压到 0.50（低于阈值→强制人工），
 *      并写明原因——"模型说了但图上没有"是最危险的情况，不能按普通中等置信度处理；
 *   3. 缺失就是 null，绝不在服务端补默认值（数量不默认 1，单位不默认 mm）。
 */

export interface FieldRow {
  seq: number;
  field_key: string;
  field_label: string;
  field_value: string | null;
  raw_text: string | null;
  value_type: 'text' | 'number' | 'dimension' | 'enum' | 'date';
  value_num: number | null;
  tol_upper: number | null;
  tol_lower: number | null;
  unit: string | null;
  is_key_field: boolean;
  confidence: number | null;
  page_no: number | null;
  bbox: number[] | null;
  review_note: string | null;
}

export interface BuildResult {
  rows: FieldRow[];
  /** 模型输出里字典没有的键：记录下来用于发现"图纸里有新字段类型" */
  unknownKeys: string[];
  /** 被规则拦下的项：用于在接口返回里给人看 */
  issues: string[];
  missingKeyFields: string[];
}

const NO_EVIDENCE_CONF = 0.5;

export function normalizeText(s: string): string {
  return s
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[φø∅]/g, 'Φ')
    // OCR 常把 Ra 认成 Rα，两种写法要能匹配到同一个文本块
    .replace(/[Αα]/g, 'A')
    // 欧制图纸的小数逗号：45,9 与 45.9 视为同一个值
    .replace(/(\d),(?=\d)/g, '$1.')
    .replace(/[\s\u00a0]+/g, '')
    // 注意：冒号不能去掉，否则 1:1 会变成 "11"（长度 2），永远匹配不到证据
    .replace(/[（）()：，,。;；'"`“”‘’]/g, '');
}

interface Evidence {
  page_no: number;
  bbox: number[];
  conf: number;
}

function findEvidence(token: string | null, pages: OcrPage[]): Evidence | null {
  if (!token) return null;

  // 技术要求是一段多行文本，整段不可能落在同一个文本块里。
  // 按句子切开，任意一句命中就算有证据。
  const anchors = token
    .split(/[;；。\n]/)
    .map((x) => normalizeText(x))
    .filter((x) => x.length >= 2)
    .map((x) => ({ text: x.slice(0, 24), exact: x.length < 3 }));
  if (anchors.length === 0) return null; // 太短（如 "2"）匹配无意义，只制造假证据

  let best: Evidence | null = null;
  for (const p of pages) {
    for (const b of p.blocks) {
      const t = normalizeText(b.text);
      // 两个字符的短值（图幅 A3、版本 00）只在"整块文字完全相同"时才算证据，
      // 否则 "A3" 会命中 "A30"、尺寸里的 "00" 会命中 "R00"，制造假证据。
      const hit = anchors.some((a) => (a.exact ? t === a.text : t.includes(a.text)));
      if (!hit) continue;
      const conf = b.conf ?? 1;
      if (!best || conf > best.conf) {
        best = { page_no: p.page_no, bbox: b.bbox, conf };
      }
    }
  }
  return best;
}

function toNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    let s = v.trim();
    if (!s) return null;
    // 欧制图纸常见小数逗号（±0,2）：只有"单个逗号且后面是小数位"时才当小数点，
    // 否则按千分位去掉，避免 0,2 被解析成 2
    if (/^-?\d{1,3},\d{1,4}$/.test(s)) {
      s = s.replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
    const n = Number(s.replace(/^\+/, ''));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function toText(v: unknown): string | null {
  if (typeof v === 'string') {
    const s = v.trim();
    return s ? s : null;
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

function clampConf(v: unknown): number | null {
  const n = toNumber(v);
  if (n === null) return null;
  return Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
}

interface RawField {
  value?: unknown;
  raw?: unknown;
  confidence?: unknown;
  page?: unknown;
  nominal?: unknown;
  tol_upper?: unknown;
  tol_lower?: unknown;
  unit?: unknown;
}

function readField(item: unknown): RawField {
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    return item as RawField;
  }
  // 容忍模型直接给标量：{ "material": "SUS304" }
  return { value: item };
}

/** 统一证据校验：有证据取 min(模型置信度, 文本块置信度)；无证据压到 0.50 并注明 */
function settle(
  modelConf: number | null,
  token: string | null,
  pages: OcrPage[]
): { confidence: number | null; evidence: Evidence | null; note: string | null } {
  const ev = findEvidence(token, pages);
  if (!ev) {
    if (modelConf === null) return { confidence: null, evidence: null, note: null };
    return {
      confidence: Math.min(modelConf, NO_EVIDENCE_CONF),
      evidence: null,
      note: '图上未找到该值对应的文本块，可能是模型推断，必须人工核对',
    };
  }
  const conf = modelConf === null ? null : Math.min(modelConf, ev.conf);
  return { confidence: conf, evidence: ev, note: null };
}

function specRows(
  spec: FieldSpec,
  raw: RawField | undefined,
  pages: OcrPage[],
  issues: string[]
): FieldRow | null {
  const value = toText(raw?.value);
  if (value === null) {
    if (!spec.isKey) return null; // 非关键字段缺失不落行，避免表格噪音
    return {
      seq: 1,
      field_key: spec.key,
      field_label: spec.label,
      field_value: null,
      raw_text: null,
      value_type: spec.valueType,
      value_num: null,
      tol_upper: null,
      tol_lower: null,
      unit: null,
      is_key_field: true,
      confidence: null,
      page_no: null,
      bbox: null,
      review_note: '图中未识别到该关键字段，必须人工补填',
    };
  }

  let fieldValue: string | null = value;
  let valueNum: number | null = null;

  if (spec.valueType === 'number') {
    valueNum = toNumber(value);
    if (valueNum === null) {
      issues.push(`${spec.label}：模型给出「${value}」，不是数字，已置为 null`);
      fieldValue = null;
    }
  }
  if (spec.key === 'unit_system') {
    const v = normalizeText(value);
    if (v.includes('INCH')) fieldValue = 'inch';
    else if (v.includes('METRIC') || v === 'MM' || v.includes('MM')) fieldValue = 'metric';
    else {
      issues.push(`单位制式：模型给出「${value}」，既不是 metric 也不是 inch，已置为 null`);
      fieldValue = null;
    }
  }

  const pageNo = toNumber(raw?.page);
  const token = toText(raw?.raw) ?? fieldValue;
  const { confidence, evidence, note } = settle(clampConf(raw?.confidence), token, pages);

  if (fieldValue === null) {
    return {
      seq: 1,
      field_key: spec.key,
      field_label: spec.label,
      field_value: null,
      raw_text: toText(raw?.raw),
      value_type: spec.valueType,
      value_num: null,
      tol_upper: null,
      tol_lower: null,
      unit: null,
      is_key_field: Boolean(spec.isKey),
      confidence: null,
      page_no: null,
      bbox: null,
      review_note: '模型输出的值未通过格式校验，已置为 null，请人工核对',
    };
  }

  return {
    seq: 1,
    field_key: spec.key,
    field_label: spec.label,
    field_value: fieldValue,
    raw_text: toText(raw?.raw),
    value_type: spec.valueType,
    value_num: valueNum,
    tol_upper: null,
    tol_lower: null,
    unit: null,
    is_key_field: Boolean(spec.isKey),
    confidence,
    page_no: evidence?.page_no ?? (pageNo !== null ? Math.round(pageNo) : null),
    bbox: evidence?.bbox ?? null,
    review_note: note,
  };
}

export function dimensionRows(
  items: unknown,
  pages: OcrPage[],
  issues: string[]
): FieldRow[] {
  if (!Array.isArray(items)) return [];
  const rows: FieldRow[] = [];
  const seen = new Set<string>();

  for (const item of items.slice(0, MAX_DIMENSIONS)) {
    const f = readField(item);
    const nominal = toNumber(f.nominal ?? f.value);
    if (nominal === null) {
      issues.push('尺寸：有一条缺少公称值，已跳过');
      continue;
    }
    const tolUpper = toNumber(f.tol_upper);
    const tolLower = toNumber(f.tol_lower);
    const rawText = toText(f.raw);

    // 数量必须进临时去重键：4×Ø10 与 1×Ø10 是同规格但不同特征，
    // 合并会让第 5 步的工序参数（钻孔几个）丢掉信息。
    const qty = Number((rawText ?? '').match(/^\s*(\d{1,3})\s*[×xX*]\s*/)?.[1] ?? 1);
    const unitText = toText(f.unit);
    const key = `${qty}|${nominal}|${tolUpper}|${tolLower}|${unitText ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);

    // 关键尺寸只认两类：带公差，或带配合代号（Ø20H7 / Ø18g6 / Ø25js6）。
    // 口径已由工艺员确认：无公差、无配合的普通外形/定位尺寸不算 K1，
    // 否则一张 38 字段的图会有 25 个"关键尺寸"逐条强制人工，把注意力平均撒在不会报废的尺寸上。
    const rawDim = rawText ?? '';
    const hasFitCode = /[ØΦφ]\s*\d+(?:\.\d+)?\s*(?:JS|H|h|G|g|F|f|E|e|D|d|K|k|M|m|N|n)[5-9]/i.test(rawDim);
    const isKey = tolUpper !== null || tolLower !== null || hasFitCode;
    const pageNo = toNumber(f.page);
    const { confidence, evidence, note } = settle(
      clampConf(f.confidence),
      rawText ?? String(nominal),
      pages
    );

    rows.push({
      seq: rows.length + 1,
      field_key: 'dimension',
      field_label: DIMENSION_LABEL,
      field_value: rawText ?? String(nominal),
      raw_text: rawText,
      value_type: 'dimension',
      value_num: nominal,
      tol_upper: tolUpper,
      tol_lower: tolLower,
      unit: toText(f.unit),
      is_key_field: isKey,
      confidence,
      page_no: evidence?.page_no ?? (pageNo !== null ? Math.round(pageNo) : null),
      bbox: evidence?.bbox ?? null,
      review_note: note,
    });
  }
  return rows;
}

/** 大图分块 OCR 会把零件位号、技术要求编号识别成孤立的小整数，模型容易误当尺寸。
 * 这里做一次确定性过滤：无公差、raw 是裸整数的尺寸行，必须紧邻带 Ø/R/±/°/× 的文本块才保留。
 * 依据是几何位置——真正的尺寸标注总是和尺寸线/符号挨着，位号气泡则孤立在视图边缘。 */
export function pruneDetachedIntegers(rows: FieldRow[], pages: OcrPage[]): FieldRow[] {
  const strong = /[ØΦφø±R°×xX*M]/;
  const anchors: number[][] = [];
  for (const p of pages) {
    for (const b of p.blocks) {
      if (strong.test(b.text)) anchors.push(b.bbox);
    }
  }
  const near = (bbox: number[]) => {
    const [x0, y0, x1, y1] = bbox;
    return anchors.some(
      ([ax0, ay0, ax1, ay1]) =>
        ax0 < x1 + 60 && ax1 > x0 - 60 && ay0 < y1 + 60 && ay1 > y0 - 60
    );
  };
  return rows.filter((r) => {
    if (r.field_key !== 'dimension') return true;
    if (r.tol_upper !== null || r.tol_lower !== null) return true;
    if (!/^\d{1,3}$/.test((r.raw_text ?? '').trim())) return true;
    return r.bbox !== null && near(r.bbox);
  });
}

/** 图纸上常常同时存在两个比例：标题栏的整张比例，和局部视图（剖面/详图）的比例。
 * 模型只看文本，分不清哪个是标题栏，实测 DWG-0002 就取了局部视图的 1:1（标题栏是 5:1）。
 * 这里做一次确定性核对：只要 OCR 里出现 "SCALE/比例" 开头的比例，就必须与识别值一致。 */
function crossCheckScale(rows: FieldRow[], pages: OcrPage[], issues: string[]) {
  const row = rows.find((r) => r.field_key === 'scale');
  if (!row || !row.field_value) return;

  const declared = new Set<string>();
  for (const p of pages) {
    for (const b of p.blocks) {
      const m = b.text.match(
        /(?:SCALE|比例|MASSSTAB)\s*[:：]?\s*(\d+(?:[.,]\d+)?)\s*[:：]\s*(\d+(?:[.,]\d+)?)/i
      );
      if (m) declared.add(`${m[1].replace(',', '.')}:${m[2].replace(',', '.')}`);
    }
  }
  if (declared.size === 0) return;

  const value = row.field_value.replace(/\s+/g, '').replace(',', '.');
  if (declared.has(value)) return;

  row.confidence = Math.min(row.confidence ?? 0.5, 0.5);
  row.review_note = `标题栏比例是 ${[...declared].join(' / ')}，识别值为 ${row.field_value}，需人工核对`;
  issues.push(`比例与标题栏不一致：识别 ${row.field_value}，标题栏 ${[...declared].join('/')}`);
}

/** 单位制式推断：GB/T 14689、ISO 128-1 约定图样默认单位为毫米，"图上没写"是合法省略。
 * 但这里不直接默认——必须有旁证（通用公差为 ISO/DIN/GB 标准，或尺寸使用小数逗号），
 * 而且推断依据必须写进 review_note，核对页上一眼可见；旁证不足时仍保持 null 转人工。 */
function inferUnitSystem(rows: FieldRow[], pages: OcrPage[], issues: string[]) {
  const row = rows.find((r) => r.field_key === 'unit_system');
  if (!row || row.field_value) return;

  const text = pages.flatMap((p) => p.blocks.map((b) => b.text)).join('\n');
  const isoLike = /ISO\s*2768|DIN\s*\d|GB\/?T\s*1804/i.test(text);
  const decimalComma = /\d,\d/.test(text);
  if (!isoLike && !decimalComma) return;

  const why = [isoLike && '通用公差为 ISO/DIN 标准', decimalComma && '尺寸使用小数逗号']
    .filter(Boolean)
    .join('、');
  row.field_value = 'metric';
  row.confidence = 0.7;
  row.review_note = `图上未标注单位；依据${why}，按制图标准默认公制（mm），请确认`;
  issues.push('单位未标注，已按制图标准推断为公制');
}

/** 图号回退：很多企业的标题栏只有"零件名称/零件代号"，图号就是零件代号。
 * 留空会让每张图都卡一条无意义的人工待办，所以回退填充，但必须标注来源并压低置信度。 */
function checkDrawingNo(rows: FieldRow[], issues: string[]) {
  const no = rows.find((r) => r.field_key === 'drawing_no');
  const name = rows.find((r) => r.field_key === 'part_name');
  const nameVal = name?.field_value?.trim();
  if (!no || !nameVal) return;

  if (!no.field_value) {
    no.field_value = nameVal;
    no.confidence = 0.6;
    no.review_note = '标题栏没有独立图号栏，已按零件代号回退，请确认';
    issues.push('图号按零件代号回退，待确认');
    return;
  }
  if (normalizeText(no.field_value) === normalizeText(nameVal)) {
    no.confidence = Math.min(no.confidence ?? 0.6, 0.75);
    no.review_note = '图号与零件名称相同（标题栏无独立图号栏），已按零件代号取值，请确认';
    issues.push('图号疑似零件代号，已标注待确认');
  }
}

export function buildRows(modelJson: unknown, pages: OcrPage[]): BuildResult {
  const issues: string[] = [];
  const rows: FieldRow[] = [];

  if (!modelJson || typeof modelJson !== 'object' || Array.isArray(modelJson)) {
    return {
      rows: [],
      unknownKeys: [],
      issues: ['模型返回的不是一个 JSON 对象，无法抽取字段'],
      missingKeyFields: FIELD_SPECS.filter((f) => f.isKey).map((f) => f.label),
    };
  }

  const obj = modelJson as Record<string, unknown>;
  const known = new Set<string>([...FIELD_SPECS.map((f) => f.key), 'dimensions']);
  const unknownKeys = Object.keys(obj).filter((k) => !known.has(k));

  for (const spec of FIELD_SPECS) {
    const row = specRows(spec, readField(obj[spec.key]), pages, issues);
    if (row) rows.push(row);
  }
  rows.push(...dimensionRows(obj.dimensions, pages, issues));
  crossCheckScale(rows, pages, issues);
  inferUnitSystem(rows, pages, issues);
  checkDrawingNo(rows, issues);

  const missingKeyFields = rows
    .filter((r) => r.is_key_field && r.field_value === null)
    .map((r) => r.field_label);

  return { rows, unknownKeys, issues, missingKeyFields };
}
