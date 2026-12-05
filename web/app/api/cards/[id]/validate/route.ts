import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { runRuleCheck } from '@/lib/process/validate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EDITABLE = ['draft', 'generated', 'editing', 'rejected'];

export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  if (!UUID.test(params.id)) {
    return NextResponse.json({ ok: false, message: '工序卡 id 不合法' }, { status: 400 });
  }
  try {
    const db = supabaseAdmin();
    // 提交后的卡不再允许重跑：rule_check 是签审依据的快照，
    // 提交后覆盖它会让审核/批准环节看到的结论与签字时不一致。
    const { data: card, error } = await db
      .from('process_cards')
      .select('status')
      .eq('id', params.id)
      .maybeSingle();
    if (error) throw new Error(`读取工序卡失败：${error.message}`);
    if (!card) return NextResponse.json({ ok: false, message: '工序卡不存在' }, { status: 404 });
    if (!EDITABLE.includes(card.status as string)) {
      return NextResponse.json(
        {
          ok: false,
          message: `卡片状态「${card.status}」不能重新校验`,
          hint: '提交后规则结论已冻结；需要修改请等驳回，锁定后请走改版',
        },
        { status: 409 }
      );
    }
    const report = await runRuleCheck(db, params.id);
    return NextResponse.json({ ok: true, ...report });
  } catch (e) {
    return NextResponse.json({ ok: false, message: (e as Error).message }, { status: 500 });
  }
}
