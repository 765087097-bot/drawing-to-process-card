import type {
  PdfCardInput,
  PdfModel,
  PdfSignoff,
  PdfStepCell,
  RawRow,
} from './types';

/** 空值统一为空字符串；其余转字符串 */
function s(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v);
}

/** 展示用空值占位，与打印页一致（'—'） */
function dash(v: unknown): string {
  const t = s(v).trim();
  return t === '' ? '—' : t;
}

/** 时间格式化为 YYYY-MM-DD HH:mm:ss；无法解析时返回 '—' */
function fmtTime(iso: unknown): string {
  const t = s(iso);
  if (t === '') return '—';
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

function firstArticle(v: unknown): string {
  if (v === null || v === undefined) return '—';
  return v ? '是' : '否';
}

function signoffOf(
  sorted: RawRow[],
  role: string,
  action: string,
): PdfSignoff | null {
  const row = sorted.find((x) => s(x.role) === role && s(x.action) === action);
  if (!row) return null;
  return { actor: dash(row.actor), time: fmtTime(row.created_at) };
}

/**
 * 把查询结果规范化为 PDF 视图模型。
 * 字段取值口径与打印页一致：
 *  - 图纸字段仅取 confirmed / corrected，corrected_value 优先；
 *  - 签审按 created_at 升序取第一条命中（author/submit、reviewer/approve、approver/approve）。
 */
export function buildModel(input: PdfCardInput): PdfModel {
  const { card, drawing, fields, steps, signoffs } = input;

  const fieldMap = new Map<string, string>();
  for (const f of fields ?? []) {
    const status = s(f.review_status);
    if (!['confirmed', 'corrected'].includes(status)) continue;
    const v = f.corrected_value ?? f.field_value;
    const t = s(v);
    if (t !== '') fieldMap.set(s(f.field_key), t);
  }

  // 打印页按 created_at 升序取第一条命中
  const sortedSignoffs = [...(signoffs ?? [])].sort((a, b) =>
    s(a.created_at).localeCompare(s(b.created_at)),
  );

  const modelSteps: PdfStepCell[] = (steps ?? []).map((st) => ({
    no: dash(st.step_no),
    name: dash(st.step_name),
    content: s(st.step_content),
    equipment: dash(st.equipment),
    fixture: dash(st.fixture),
    tool: dash(st.tool),
    gauge: dash(st.gauge),
    rpm: dash(st.spindle_rpm),
    feed: dash(st.feed_rate),
    depth: dash(st.cut_depth),
    cooling: dash(st.cooling),
    unitTime: dash(st.unit_time_min),
    setupTime: dash(st.setup_time_min),
    item: dash(st.inspection_item),
    method: s(st.inspection_method),
    firstArticle: firstArticle(st.first_article),
    patrol: dash(st.patrol_freq),
  }));

  return {
    cardNo: s(card.card_no),
    version: `v${s(card.card_version)}`,
    drawingNo: dash(drawing?.drawing_no),
    partName: dash(drawing?.part_name),
    material: dash(fieldMap.get('material')),
    quantity: dash(fieldMap.get('quantity')),
    drawingVersion: dash(drawing?.drawing_version),
    ruleText: `阻断 ${s(card.blocked_count) || '0'} / 提醒 ${s(card.warn_count) || '0'}`,
    surface: dash(fieldMap.get('surface_treatment')),
    heat: dash(fieldMap.get('heat_treatment')),
    lockedAt: fmtTime(card.locked_at),
    approver: dash(card.confirmed_by),
    steps: modelSteps,
    author: signoffOf(sortedSignoffs, 'author', 'submit'),
    docChecked: signoffOf(sortedSignoffs, 'doc_control', 'approve'),
    reviewer: signoffOf(sortedSignoffs, 'reviewer', 'approve'),
    qualityChecked: signoffOf(sortedSignoffs, 'quality', 'approve'),
    approverSign: signoffOf(sortedSignoffs, 'approver', 'approve'),
    hash: s(card.lock_hash),
  };
}
