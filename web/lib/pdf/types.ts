/**
 * PDF 导出纯函数的入参与视图模型。
 * 入参与 csv/xlsx 导出分支使用同一份查询结果（card / drawing / fields / steps / signoffs），
 * 不携带任何请求上下文，便于单测与复用。
 */

export type RawRow = Record<string, unknown>;

/** 路由查询结果的原始集合（字段名与数据库列一致） */
export interface PdfCardInput {
  card: RawRow;
  drawing: RawRow | null;
  fields: RawRow[];
  steps: RawRow[];
  signoffs: RawRow[];
}

export interface PdfSignoff {
  actor: string;
  /** 已格式化的时间字符串 */
  time: string;
}

export interface PdfStepCell {
  no: string;
  name: string;
  content: string;
  equipment: string;
  fixture: string;
  tool: string;
  gauge: string;
  rpm: string;
  feed: string;
  depth: string;
  cooling: string;
  unitTime: string;
  setupTime: string;
  item: string;
  method: string;
  firstArticle: string;
  patrol: string;
}

/** 规范化后的视图模型，字段与打印页 web/app/cards/[id]/print/page.tsx 一一对应 */
export interface PdfModel {
  cardNo: string;
  version: string;
  drawingNo: string;
  partName: string;
  material: string;
  quantity: string;
  drawingVersion: string;
  ruleText: string;
  surface: string;
  heat: string;
  lockedAt: string;
  approver: string;
  steps: PdfStepCell[];
  author: PdfSignoff | null;
  /** 第 1 关 文控（可能为空：四级签审上线前锁定的老卡没有这一签） */
  docChecked: PdfSignoff | null;
  reviewer: PdfSignoff | null;
  /** 第 3 关 质量 */
  qualityChecked: PdfSignoff | null;
  approverSign: PdfSignoff | null;
  hash: string;
}
