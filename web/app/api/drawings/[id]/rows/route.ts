import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { LONG_TABLE_HEADER } from '@/lib/ai/doubao-extract';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f-]{36}$/i;

type FieldRow = {
  id: string;
  seq: number;
  field_key: string;
  field_label: string | null;
  field_value: string | null;
  raw_text: string | null;
  value_num: number | null;
  tol_upper: number | null;
  tol_lower: number | null;
  unit: string | null;
  confidence: number | null;
  review_status: string | null;
  review_note: string | null;
  corrected_value: string | null;
  route: string | null;
  page_no: number | null;
  bbox: number[] | null;
};

/** 依据来源：谁产出的这一行。抽屉里也要显示，所以不在前端猜。 */
const ROUTE_LABEL: Record<string, string> = {
  vlm: '豆包视觉',
  ocr: 'OCR+规则',
  rule: 'OCR+规则',
  auto: '规则自动',
  similar: '参考历史卡',
  deepseek: 'DeepSeek 补全',
  manual: '人工录入',
};

/**
 * route 列在库里是受控写入的（插入时给非默认值会被 PG 拒），
 * 所以视觉产出的行靠 toFieldRows 写的 review_note「<provider>视觉直读」来认。
 */
function sourceLabel(r: FieldRow): string {
  const note = r.review_note ?? '';
  const m = /^(\S{2,20})视觉直读$/.exec(note.trim());
  if (m) return m[1];
  if (note.includes('视觉')) return '视觉直读';
  return r.route ? ROUTE_LABEL[r.route] ?? r.route : '';
}

/**
 * GET /api/drawings/[id]/rows?format=csv|json
 * 「抽取结果长表」：图号 + 字段键 + 值 + 公差 + 单位 + 置信度 + 来源 + 原文。
 * 这张表就是接入豆包后要落的那张表——API 与页面导出共用同一份定义。
 */
export async function GET(req: NextRequest, ctx: { params: { id: string } }) {
  const id = ctx.params.id;
  if (!UUID.test(id)) return NextResponse.json({ ok: false, message: '图纸 id 不合法' }, { status: 400 });
  const format = (req.nextUrl.searchParams.get('format') ?? 'json').toLowerCase();

  const db = supabaseAdmin();
  const { data: drawing, error: dErr } = await db
    .from('drawings')
    .select('id, drawing_no, file_name')
    .eq('id', id)
    .maybeSingle();
  if (dErr) return NextResponse.json({ ok: false, message: dErr.message }, { status: 500 });
  if (!drawing) return NextResponse.json({ ok: false, message: '图纸不存在' }, { status: 404 });

  const { data, error } = await db
    .from('drawing_fields')
    .select('id, seq, field_key, field_label, field_value, raw_text, value_num, tol_upper, tol_lower, unit, confidence, review_status, review_note, corrected_value, route, page_no, bbox')
    .eq('drawing_id', id)
    .order('seq', { ascending: true });
  if (error) return NextResponse.json({ ok: false, message: error.message }, { status: 500 });

  const drawingNo = (drawing.drawing_no as string | null) ?? (drawing.file_name as string) ?? id.slice(0, 8);
  const raw = (data ?? []) as FieldRow[];
  const rows = raw.map((r) => ({
    图号: drawingNo,
    字段键: r.field_key,
    字段: r.field_label ?? r.field_key,
    值: r.corrected_value ?? r.field_value ?? '',
    数值: r.value_num ?? '',
    上偏差: r.tol_upper ?? '',
    下偏差: r.tol_lower ?? '',
    单位: r.unit ?? '',
    置信度: r.confidence ?? '',
    依据来源: sourceLabel(r),
    原文: r.raw_text ?? '',
    人工状态: r.review_status ?? '',
  }));
  // CSV 只要上面 12 列；JSON 额外带上抽屉要用的证据字段
  const rowsDetail = raw.map((r, i) => ({
    ...rows[i],
    id: r.id,
    route: r.route,
    pageNo: r.page_no ?? 1,
    bbox: Array.isArray(r.bbox) && r.bbox.length === 4 ? r.bbox : null,
    核对备注: r.review_note ?? '',
  }));

  if (format === 'csv') {
    const header = [...(LONG_TABLE_HEADER as readonly string[]), '人工状态'];
    // toCsv 的列固定，这里补一列，单独拼
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [header.join(',')];
    for (const r of rows) lines.push(header.map((h) => esc((r as Record<string, unknown>)[h])).join(','));
    const csv = '\ufeff' + lines.join('\n');
    const fname = encodeURIComponent(`抽取长表_${drawingNo}.csv`);
    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="extract_long.csv"; filename*=UTF-8''${fname}`,
      },
    });
  }

  return NextResponse.json({ ok: true, drawingNo, count: rows.length, rows: rowsDetail });
}
