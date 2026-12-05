import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { embedCardById } from '@/lib/process/card-embed';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * 向量回填：把库里"已定稿但没有向量"的工序卡补进检索池。
 *
 * 为什么需要它：向量写入挂在批准/导出两个动作上，历史上已经定稿的卡（以及当时还没做这步的卡）
 * 不会自动补。缺向量 = 这张卡永远召不回来，卡越多越浪费。
 *
 * 用法：
 *   POST /api/admin/backfill-embeddings            // 补全部缺向量的定稿卡
 *   POST /api/admin/backfill-embeddings {"limit":10}
 *   POST /api/admin/backfill-embeddings {"cardIds":["..."],"force":true}
 */
const EMBEDDABLE = ['locked', 'exported'];

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as {
    cardIds?: string[];
    limit?: number;
    force?: boolean;
  };

  const db = supabaseAdmin();
  let ids: string[] = [];

  if (body.cardIds?.length) {
    ids = body.cardIds;
  } else {
    let q = db
      .from('process_cards')
      .select('id')
      .in('status', EMBEDDABLE)
      .order('created_at', { ascending: true })
      .limit(Math.min(Math.max(body.limit ?? 200, 1), 500));
    if (!body.force) q = q.is('embedding', 'null');
    const { data, error } = await q;
    if (error) return NextResponse.json({ ok: false, message: error.message }, { status: 500 });
    ids = (data ?? []).map((r) => r.id as string);
  }

  const results = [];
  for (const id of ids) {
    const r = await embedCardById(db, id, { force: body.force });
    results.push({ id, ...r });
  }

  const embedded = results.filter((r) => r.status === 'embedded').length;
  const skipped = results.filter((r) => r.status === 'skipped').length;
  const failed = results.filter((r) => r.status === 'failed');

  return NextResponse.json({
    ok: failed.length === 0,
    total: ids.length,
    embedded,
    skipped,
    failed: failed.length,
    errors: failed.slice(0, 5),
    results,
  });
}
