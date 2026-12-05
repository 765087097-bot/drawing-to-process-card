import Link from 'next/link';
import { notFound } from 'next/navigation';
import ReviewClient, { type FieldRowData } from '@/components/ReviewClient';
import ReparseButton from '@/components/ReparseButton';
import { bucketDrawings, supabaseAdmin } from '@/lib/supabase/server';
import { signedUrlTtl, uploadEnabled } from '@/lib/env';

export const dynamic = 'force-dynamic';

interface DrawingRow {
  id: string;
  file_name: string;
  file_path: string;
  mime_type: string;
  drawing_no: string | null;
  part_name: string | null;
  status: string;
  page_count: number;
  avg_confidence: number | null;
}

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export default async function ReviewPage({ params }: { params: { id: string } }) {
  const db = supabaseAdmin();

  // 图纸与字段互不依赖，并发读取；签名 URL 依赖图纸，放在后面
  const [drawingRes, fieldsRes] = await Promise.all([
    db
      .from('drawings')
      .select('id, file_name, file_path, mime_type, drawing_no, part_name, status, page_count, avg_confidence')
      .eq('id', params.id)
      .maybeSingle<DrawingRow>(),
    db
      .from('drawing_fields')
      .select(
        'id, field_key, field_label, field_value, raw_text, value_type, value_num, tol_upper, tol_lower, unit, is_key_field, confidence, route, review_status, corrected_value, review_note, page_no, bbox'
      )
      .eq('drawing_id', params.id)
      .order('seq'),
  ]);

  const { data: d, error } = drawingRes;
  if (error) {
    return (
      <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
        读取图纸失败：{error.message}
      </div>
    );
  }
  if (!d) notFound();

  const { data: fieldData, error: fErr } = fieldsRes;
  if (fErr) {
    return (
      <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
        读取字段失败：{fErr.message}
      </div>
    );
  }

  const fields: FieldRowData[] = (fieldData ?? []).map((f) => ({
    ...(f as Omit<FieldRowData, 'value_num' | 'tol_upper' | 'tol_lower' | 'confidence'>),
    value_num: num(f.value_num),
    tol_upper: num(f.tol_upper),
    tol_lower: num(f.tol_lower),
    confidence: num(f.confidence),
    bbox: Array.isArray(f.bbox) ? (f.bbox as number[]) : null,
  }));

  const isPdf = d.mime_type === 'application/pdf';
  const signed = await db.storage.from(bucketDrawings()).createSignedUrl(d.file_path, signedUrlTtl());
  const previewUrl = signed.data?.signedUrl ?? null;

  if (fields.length === 0) {
    return (
      <div className="space-y-4">
        <Link href="/" className="text-xs text-brand hover:underline">
          ← 回工作台
        </Link>
        <div className="rounded-lg border border-dashed border-line bg-white p-8">
          <h1 className="text-lg font-semibold">{d.file_name}</h1>
          <p className="mt-2 text-sm text-slate-600">
            这张图纸还没有识别结果（当前状态：{d.status}）。识别会调用 OCR 与 DeepSeek，并写入 ai_logs。
          </p>
          {uploadEnabled() && (
            <div className="mt-4">
              <ReparseButton id={d.id} label={d.status === 'failed' ? '重新识别' : '开始识别'} />
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <ReviewClient
      drawing={{
        id: d.id,
        file_name: d.file_name,
        drawing_no: d.drawing_no,
        part_name: d.part_name,
        status: d.status,
        page_count: d.page_count,
        avg_confidence: num(d.avg_confidence),
      }}
      fields={fields}
      previewUrl={previewUrl}
      isPdf={isPdf}
    />
  );
}
