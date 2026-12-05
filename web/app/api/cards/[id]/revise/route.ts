import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { currentUser } from '@/lib/env';
import { SignoffError, reviseCard } from '@/lib/process/signoff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  if (!UUID.test(params.id)) {
    return NextResponse.json({ ok: false, message: '工序卡 id 不合法' }, { status: 400 });
  }
  let body: { reason?: unknown; actor?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, message: '请求体不是合法 JSON' }, { status: 400 });
  }
  const reason = String(body.reason ?? '');
  const actor = String(body.actor ?? '').trim() || currentUser();

  try {
    const r = await reviseCard(supabaseAdmin(), params.id, actor, reason);
    return NextResponse.json({ ok: true, actor, ...r });
  } catch (e) {
    if (e instanceof SignoffError) {
      return NextResponse.json(
        { ok: false, message: e.message, hint: e.hint },
        { status: e.status }
      );
    }
    return NextResponse.json({ ok: false, message: (e as Error).message }, { status: 500 });
  }
}
