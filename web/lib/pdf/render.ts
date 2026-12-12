import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { buildModel } from './model';
import { getCardFontBytes } from './font-data';
import { formatMissing, missingChars } from './fonts';
import type { PdfCardInput, PdfModel } from './types';

/** PDF 生成失败的结构化错误；route 据此返回中文 JSON，不裸抛 500。 */
export class PdfRenderError extends Error {
  hint?: string;
  constructor(message: string, hint?: string) {
    super(message);
    this.name = 'PdfRenderError';
    this.hint = hint;
  }
}

// ---- 纸张与版式常量（对齐打印页 @page：A4 横向，margin 10mm）----
const PAGE_W = 841.89; // A4 横向宽 pt
const PAGE_H = 595.28; // A4 横向高 pt
const MARGIN = 28.35; // 10mm
const CONTENT_W = PAGE_W - MARGIN * 2;
const FOOTER_RESERVE = 36; // 底部页脚预留高度

const PAD_X = 4;
const PAD_Y = 3;

const INK = rgb(0.13, 0.13, 0.13);
const GRAY = rgb(0.42, 0.42, 0.42);
const FAINT = rgb(0.55, 0.55, 0.55);
const BORDER = rgb(0.55, 0.55, 0.55);
const HEADER_BG = rgb(0.93, 0.94, 0.96);

// 六列宽度（工序号｜工序名称·内容｜设备·夹具·刀具·量具｜参数｜工时｜检验）
const COL_W = [56, 192, 162, 136, 110, 129.19];
const COL_TITLE = [
  '工序号',
  '工序名称 / 内容',
  '设备 / 夹具 / 刀具 / 量具',
  '参数',
  '工时',
  '检验',
];

interface Block {
  text: string;
  size: number;
  color: typeof INK;
  gapAfter: number;
}
interface Cell {
  blocks: Block[];
}

const lineHeight = (size: number) => size * 1.35;

/** 逐字符贪心折行；中文按字断行，英文/数字尽量不断词（兜底仍按字符回退） */
function wrapText(
  text: string,
  font: PDFFont,
  size: number,
  maxWidth: number,
): string[] {
  const paragraphs = String(text ?? '').split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    if (para === '') {
      lines.push('');
      continue;
    }
    let cur = '';
    for (const ch of para) {
      if (cur !== '' && font.widthOfTextAtSize(cur + ch, size) > maxWidth) {
        lines.push(cur);
        cur = ch;
      } else {
        cur += ch;
      }
    }
    lines.push(cur);
  }
  return lines;
}

function cellHeight(cell: Cell, width: number, font: PDFFont): number {
  let h = PAD_Y * 2;
  for (const b of cell.blocks) {
    const lines = wrapText(b.text, font, b.size, width - PAD_X * 2);
    h += lines.length * lineHeight(b.size);
    h += b.gapAfter;
  }
  return h;
}

function drawCell(
  page: PDFPage,
  cell: Cell,
  x: number,
  width: number,
  yTop: number,
  font: PDFFont,
): void {
  let cy = yTop - PAD_Y;
  for (const b of cell.blocks) {
    const lines = wrapText(b.text, font, b.size, width - PAD_X * 2);
    for (const ln of lines) {
      cy -= lineHeight(b.size);
      page.drawText(ln, { x: x + PAD_X, y: cy, size: b.size, font, color: b.color });
    }
    cy -= b.gapAfter;
  }
}

// ---- 工序表单元格构造（文案口径与打印页一致）----
function buildCells(m: PdfModel): Cell[][] {
  return m.steps.map((st) => [
    {
      blocks: [{ text: st.no, size: 9, color: INK, gapAfter: 0 }],
    },
    {
      blocks: [
        { text: st.name, size: 8.5, color: INK, gapAfter: 2 },
        { text: st.content, size: 8, color: GRAY, gapAfter: 0 },
      ],
    },
    {
      blocks: [
        { text: `设备：${st.equipment}`, size: 8, color: INK, gapAfter: 1.5 },
        { text: `夹具：${st.fixture}`, size: 8, color: INK, gapAfter: 1.5 },
        { text: `刀具：${st.tool}`, size: 8, color: INK, gapAfter: 1.5 },
        { text: `量具：${st.gauge}`, size: 8, color: INK, gapAfter: 0 },
      ],
    },
    {
      blocks: [
        { text: `转速：${st.rpm} rpm`, size: 8, color: INK, gapAfter: 1.5 },
        { text: `进给：${st.feed} mm/r`, size: 8, color: INK, gapAfter: 1.5 },
        { text: `切深：${st.depth} mm`, size: 8, color: INK, gapAfter: 1.5 },
        { text: `冷却：${st.cooling}`, size: 8, color: INK, gapAfter: 0 },
      ],
    },
    {
      blocks: [
        { text: `单件：${st.unitTime} min`, size: 8, color: INK, gapAfter: 1.5 },
        { text: `准备：${st.setupTime} min`, size: 8, color: INK, gapAfter: 0 },
      ],
    },
    {
      blocks: [
        { text: st.item, size: 8, color: INK, gapAfter: 1.5 },
        { text: st.method, size: 8, color: GRAY, gapAfter: 1.5 },
        { text: `首件：${st.firstArticle}`, size: 8, color: INK, gapAfter: 1.5 },
        { text: `巡检：${st.patrol}`, size: 8, color: INK, gapAfter: 0 },
      ],
    },
  ]);
}

const STATIC_LABELS = `
机械加工工序卡 工序卡号 版本 图纸号 零件名称 材料 数量 图纸版本 规则校验 阻断 提醒
表面处理 热处理 锁定时间 批准人 工序号 工序名称 / 内容 设备 / 夹具 / 刀具 / 量具 参数 工时 检验
设备： 夹具： 刀具： 量具： 转速： rpm 进给： mm/r 切深： mm 冷却：
单件： min 准备： 首件： 巡检： 工艺员 文控 工艺审核 质量审核 主管批准 签字：
内容哈希（SHA-256）： 锁定后任何改动都会导致导出校验失败。 是 否 第 页 共 页
`;

function drawTableHeader(page: PDFPage, yTop: number, font: PDFFont): number {
  const h = 18;
  page.drawRectangle({
    x: MARGIN,
    y: yTop - h,
    width: CONTENT_W,
    height: h,
    color: HEADER_BG,
    borderColor: BORDER,
    borderWidth: 0.5,
  });
  let x = MARGIN;
  COL_TITLE.forEach((title, i) => {
    page.drawText(title, { x: x + PAD_X, y: yTop - h + 5, size: 8.5, font, color: INK });
    x += COL_W[i];
  });
  // 列分隔线
  x = MARGIN;
  for (let i = 0; i < COL_W.length - 1; i++) {
    x += COL_W[i];
    page.drawLine({
      start: { x, y: yTop },
      end: { x, y: yTop - h },
      thickness: 0.5,
      color: BORDER,
    });
  }
  return yTop - h;
}

function drawRow(
  page: PDFPage,
  cells: Cell[],
  yTop: number,
  font: PDFFont,
): number {
  const heights = cells.map((c, i) => cellHeight(c, COL_W[i], font));
  const h = Math.max(...heights, 14);
  let x = MARGIN;
  cells.forEach((cell, i) => {
    drawCell(page, cell, x, COL_W[i], yTop, font);
    x += COL_W[i];
  });
  // 外框 + 竖线
  page.drawRectangle({
    x: MARGIN,
    y: yTop - h,
    width: CONTENT_W,
    height: h,
    borderColor: BORDER,
    borderWidth: 0.5,
  });
  x = MARGIN;
  for (let i = 0; i < COL_W.length - 1; i++) {
    x += COL_W[i];
    page.drawLine({
      start: { x, y: yTop },
      end: { x, y: yTop - h },
      thickness: 0.5,
      color: BORDER,
    });
  }
  return yTop - h;
}

function drawHeader(page: PDFPage, model: PdfModel, font: PDFFont): number {
  let y = PAGE_H - MARGIN;
  page.drawText('机械加工工序卡', { x: MARGIN, y, size: 16, font, color: INK });

  const noW = font.widthOfTextAtSize(model.cardNo, 11);
  page.drawText(model.cardNo, {
    x: PAGE_W - MARGIN - noW,
    y,
    size: 11,
    font,
    color: INK,
  });
  const verW = font.widthOfTextAtSize(model.version, 10);
  page.drawText(model.version, {
    x: PAGE_W - MARGIN - verW,
    y: y - 14,
    size: 10,
    font,
    color: GRAY,
  });

  y -= 14;
  const subtitle = `${model.drawingNo} · ${model.partName}`;
  page.drawText(subtitle, { x: MARGIN, y: y - 2, size: 9.5, font, color: GRAY });
  y -= 22;

  page.drawRectangle({
    x: MARGIN,
    y: y + 4,
    width: CONTENT_W,
    height: 1.2,
    color: INK,
  });
  return y - 8;
}

function drawMeta(page: PDFPage, model: PdfModel, yTop: number, font: PDFFont): number {
  const items = [
    `材料：${model.material}`,
    `数量：${model.quantity}`,
    `图纸版本：${model.drawingVersion}`,
    `规则校验：${model.ruleText}`,
    `表面处理：${model.surface}`,
    `热处理：${model.heat}`,
    `锁定时间：${model.lockedAt}`,
    `批准人：${model.approver}`,
  ];
  const colW = CONTENT_W / 4;
  const rowH = 14;
  let y = yTop;
  items.forEach((text, idx) => {
    const col = idx % 4;
    const row = Math.floor(idx / 4);
    const x = MARGIN + col * colW;
    const yy = y - row * rowH - 10;
    page.drawText(text, { x, y: yy, size: 9, font, color: INK });
  });
  return y - rowH * 2 - 8;
}

function drawSignoff(page: PDFPage, model: PdfModel, yTop: number, font: PDFFont): number {
  const cols = [
    { label: '工艺员', s: model.author },
    { label: '文控', s: model.docChecked },
    { label: '工艺审核', s: model.reviewer },
    { label: '质量审核', s: model.qualityChecked },
    { label: '主管批准', s: model.approverSign },
  ];
  const colW = CONTENT_W / cols.length;
  let x = MARGIN;
  for (const c of cols) {
    page.drawLine({
      start: { x, y: yTop },
      end: { x: x + colW, y: yTop },
      thickness: 0.8,
      color: BORDER,
    });
    const actor = c.s?.actor ?? '—';
    const time = c.s?.time ?? '';
    page.drawText(`${c.label}：${actor}`, {
      x,
      y: yTop - 14,
      size: 8.5,
      font,
      color: INK,
    });
    page.drawText(time, { x, y: yTop - 26, size: 8, font, color: GRAY });
    page.drawText('签字：________________', {
      x,
      y: yTop - 46,
      size: 8.5,
      font,
      color: FAINT,
    });
    x += colW;
  }
  return yTop - 60;
}

function drawFooter(
  page: PDFPage,
  model: PdfModel,
  pageNo: number,
  pageCount: number,
  font: PDFFont,
): void {
  const hashLine = `内容哈希（SHA-256）：${model.hash || '—'}`;
  const hashLines = wrapText(hashLine, font, 7.5, CONTENT_W);
  let y = MARGIN + 20;
  for (const ln of hashLines) {
    page.drawText(ln, { x: MARGIN, y, size: 7.5, font, color: FAINT });
    y -= 10;
  }
  page.drawText('锁定后任何改动都会导致导出校验失败。', {
    x: MARGIN,
    y: MARGIN + 6,
    size: 7.5,
    font,
    color: FAINT,
  });
  const pg = `第 ${pageNo} 页 / 共 ${pageCount} 页`;
  const pgW = font.widthOfTextAtSize(pg, 7.5);
  page.drawText(pg, {
    x: PAGE_W - MARGIN - pgW,
    y: MARGIN + 6,
    size: 7.5,
    font,
    color: FAINT,
  });
}

/**
 * 数据 → PDF 字节（纯函数，不依赖请求上下文）。
 * 入参与 csv/xlsx 分支同一份查询结果；缺字时抛 PdfRenderError，由 route 转结构化中文 JSON。
 */
export async function renderCardPdf(input: PdfCardInput): Promise<Uint8Array> {
  const model = buildModel(input);

  // 逐字覆盖校验：静态文案 + 真实卡面文本，任一缺字都终止，不静默出空白方块
  const missing = missingChars(JSON.stringify(model) + STATIC_LABELS);
  if (missing.length > 0) {
    throw new PdfRenderError(
      '工序卡文本包含当前嵌入字体未覆盖的字符，已终止 PDF 导出',
      `缺字：${formatMissing(missing)}；请补充字体子集后重试`,
    );
  }

  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(getCardFontBytes());

  let page = doc.addPage([PAGE_W, PAGE_H]);
  let y = drawHeader(page, model, font);
  y = drawMeta(page, model, y, font);
  y = drawTableHeader(page, y, font);

  const rows = buildCells(model);
  for (const cells of rows) {
    const h = Math.max(...cells.map((c, i) => cellHeight(c, COL_W[i], font)), 14);
    if (y - h < MARGIN + FOOTER_RESERVE) {
      page = doc.addPage([PAGE_W, PAGE_H]);
      y = PAGE_H - MARGIN;
      y = drawTableHeader(page, y, font);
    }
    y = drawRow(page, cells, y, font);
  }

  const signH = 64;
  if (y - signH < MARGIN + FOOTER_RESERVE) {
    page = doc.addPage([PAGE_W, PAGE_H]);
    y = PAGE_H - MARGIN;
  }
  drawSignoff(page, model, y, font);

  const pages = doc.getPages();
  pages.forEach((p, idx) => drawFooter(p, model, idx + 1, pages.length, font));

  return doc.save();
}
