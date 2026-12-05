import { NextResponse } from 'next/server';
import { bucketDrawings, supabaseAdmin } from '@/lib/supabase/server';
import { signedUrlTtl } from '@/lib/env';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f-]{36}$/i;

/**
 * GET /api/drawings/[id]/image
 * 给「依据抽屉」用的图片地址：私有桶签名 URL，默认 8 小时。
 * 为什么不直接把 storage 路径给前端：前端拿不到 service_role，
 * 也不该拿到——签名链接是唯一能按次撤销的授权方式。
 */
export async function GET(_req: Request, ctx: { params: { id: string } }) {
  const id = ctx.params.id;
  if (!UUID.test(id)) return NextResponse.json({ ok: false, message: '图纸 id 不合法' }, { status: 400 });

  const db = supabaseAdmin();
  const { data, error } = await db
    .from('drawings')
    .select('id, file_path, mime_type, file_name')
    .eq('id', id)
    .maybeSingle();
  if (error) return NextResponse.json({ ok: false, message: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ ok: false, message: '图纸不存在' }, { status: 404 });

  const mime = (data.mime_type as string | null) ?? '';
  const signed = await db.storage.from(bucketDrawings()).createSignedUrl(data.file_path as string, signedUrlTtl());
  if (signed.error || !signed.data?.signedUrl) {
    return NextResponse.json({ ok: false, message: signed.error?.message ?? '签名失败' }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    url: signed.data.signedUrl,
    mime,
    isPdf: mime === 'application/pdf',
    fileName: data.file_name,
  });
}
