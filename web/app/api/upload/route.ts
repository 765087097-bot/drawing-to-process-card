import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import path from 'node:path';
import { supabaseAdmin, bucketDrawings } from '@/lib/supabase/server';
import { currentUser, uploadEnabled } from '@/lib/env';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 只接受图纸类文件。DWG/DXF 不支持——浏览器端无法渲染，也无法直接 OCR */
const ALLOWED: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/tiff': 'tif',
  'image/webp': 'webp',
};

const MAX_BYTES = 50 * 1024 * 1024;

function fail(status: number, message: string, hint?: string) {
  return NextResponse.json({ ok: false, message, hint }, { status });
}

export async function POST(req: NextRequest) {
  if (!uploadEnabled()) {
    return fail(503, '演示版未开放上传与识别，仅可查看已入库图纸');
  }
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return fail(400, '无法解析上传内容，请确认是用 multipart/form-data 提交文件');
  }

  const file = form.get('file');
  if (!(file instanceof File)) {
    return fail(400, '缺少 file 字段');
  }
  if (file.size === 0) {
    return fail(400, '文件为空');
  }
  if (file.size > MAX_BYTES) {
    return fail(413, `文件 ${(file.size / 1048576).toFixed(1)} MB，超过 50 MB 上限`);
  }
  const ext = ALLOWED[file.type];
  if (!ext) {
    return fail(
      415,
      `不支持的类型 ${file.type || '未知'}`,
      '仅支持 PDF / PNG / JPG / TIFF / WEBP。DWG、DXF 请先另存为 PDF。'
    );
  }

  const buf = Buffer.from(await file.arrayBuffer());
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

  let db;
  try {
    db = supabaseAdmin();
  } catch (e) {
    return fail(500, (e as Error).message);
  }

  // 同一个文件重复上传：直接返回已有记录，避免 Storage 里堆重复对象
  const { data: dup, error: dupErr } = await db
    .from('drawings')
    .select('id, file_name, uploaded_at, status')
    .eq('file_sha256', sha256)
    .limit(1)
    .maybeSingle();

  if (dupErr) return fail(500, `查询去重失败：${dupErr.message}`);
  if (dup) {
    return NextResponse.json({
      ok: true,
      duplicate: true,
      id: dup.id,
      fileName: dup.file_name,
      status: dup.status,
      message: '该文件此前已上传，返回已有记录',
    });
  }

  // 先在 JS 侧生成 id，路径与数据库主键保持一致，便于排障
  const id = crypto.randomUUID();
  const safeName = file.name.replace(/[^\w.\-]+/g, '_').slice(-80);
  const storagePath = `${id}/${safeName || `drawing.${ext}`}`;

  const { error: upErr } = await db.storage
    .from(bucketDrawings())
    .upload(storagePath, buf, { contentType: file.type, upsert: false });

  if (upErr) {
    const hint = /bucket/i.test(upErr.message)
      ? `Storage 里还没有名为 ${bucketDrawings()} 的桶。请在 Supabase 控制台 Storage 新建私有桶 ${bucketDrawings()}。`
      : undefined;
    return fail(500, `上传到 Storage 失败：${upErr.message}`, hint);
  }

  // 中文文件名在 Storage 里会被转义，原始名单独存库，用于展示与下载
  const originalName = Buffer.from(file.name, 'latin1').toString('utf8');

  const { data: row, error: insErr } = await db
    .from('drawings')
    .insert({
      id,
      file_name: originalName,
      file_path: storagePath,
      mime_type: file.type,
      size_bytes: file.size,
      page_count: 1,
      file_sha256: sha256,
      status: 'uploaded',
      uploaded_by: currentUser(),
    })
    .select('id, file_name, status, uploaded_at')
    .single();

  if (insErr) {
    // 入库失败要把 Storage 里的对象回收，避免孤儿文件
    await db.storage.from(bucketDrawings()).remove([storagePath]);
    return fail(
      500,
      `写入 drawings 表失败：${insErr.message}`,
      insErr.code === '42P01' ? '表不存在，请先在 Supabase SQL Editor 执行 db/001_init.sql' : undefined
    );
  }

  return NextResponse.json({
    ok: true,
    duplicate: false,
    id: row.id,
    fileName: row.file_name,
    status: row.status,
    storagePath,
    message: '上传成功',
  });
}
