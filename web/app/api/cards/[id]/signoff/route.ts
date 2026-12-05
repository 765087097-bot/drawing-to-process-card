import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { currentRole, currentUser } from '@/lib/env';
import { ROLE_LABEL } from '@/lib/auth/roles';
import {
  SignoffError,
  submitCard,
  reviewCard,
  approveCard,
} from '@/lib/process/signoff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(status: number, message: string, hint?: string) {
  return NextResponse.json({ ok: false, message, hint }, { status });
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  if (!UUID.test(params.id)) return fail(400, '工序卡 id 不合法');

  let body: { role?: unknown; action?: unknown; actor?: unknown; comment?: unknown };
  try {
    body = await req.json();
  } catch {
    return fail(400, '请求体不是合法 JSON');
  }

  const role = String(body.role ?? '');
  const action = String(body.action ?? '');
  // 签审人一律取登录身份，不接受前端传 actor，避免冒名
  const actor = currentUser();
  const comment = typeof body.comment === 'string' ? body.comment : '';

  /**
   * 角色-动作必须匹配：审核动作只有审核员能发，批准只有主管能发。
   * 只靠界面隐藏按钮不够，这里兜住直接调接口的情况。
   */
  const sessionRole = currentRole();
  const required: Record<string, string> = { author: 'engineer', reviewer: 'reviewer', approver: 'approver' };
  const need = required[role];
  if (need && sessionRole !== need) {
    return fail(
      403,
      `当前角色「${ROLE_LABEL[sessionRole]}」不能执行 ${role}/${action} 签审动作`,
      `该动作需要「${need}」岗位账号`
    );
  }

  try {
    const db = supabaseAdmin();
    if (role === 'author' && action === 'submit') {
      const r = await submitCard(db, params.id, actor, comment);
      return NextResponse.json({ ok: true, actor, ...r });
    }
    if (role === 'reviewer' && (action === 'approve' || action === 'reject')) {
      const r = await reviewCard(db, params.id, actor, action, comment);
      return NextResponse.json({ ok: true, actor, ...r });
    }
    if (role === 'approver' && (action === 'approve' || action === 'reject')) {
      const r = await approveCard(db, params.id, actor, action, comment);
      return NextResponse.json({ ok: true, actor, ...r });
    }
    return fail(400, `不支持的签审动作：${role}/${action}`);
  } catch (e) {
    if (e instanceof SignoffError) return fail(e.status, e.message, e.hint);
    return fail(500, (e as Error).message);
  }
}
