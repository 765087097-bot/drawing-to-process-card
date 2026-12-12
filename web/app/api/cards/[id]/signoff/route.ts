import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { currentRole, currentUser } from '@/lib/env';
import { ROLE_LABEL, can } from '@/lib/auth/roles';
import { SignoffError, STAGES, submitCard, signStage } from '@/lib/process/signoff';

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
  const sessionRole = currentRole();

  /**
   * 角色-动作必须匹配：四关各由对应岗位签发。
   * 权限键在 roles.ts，关卡在 signoff.ts 的 STAGES，这里只做查表 + 兜底，
   * 所以直接调接口（绕开页面）也拿不到别的岗位的签字权。
   */
  if (action === 'submit') {
    if (role !== 'author') return fail(400, `不支持的签审动作：${role}/${action}`);
    if (!can(sessionRole, 'submit')) {
      return fail(403, `当前角色「${ROLE_LABEL[sessionRole]}」不能提交工序卡`, '该动作需要「工艺员」岗位账号');
    }
    try {
      const r = await submitCard(supabaseAdmin(), params.id, actor, comment);
      return NextResponse.json({ ok: true, actor, ...r });
    } catch (e) {
      if (e instanceof SignoffError) return fail(e.status, e.message, e.hint);
      return fail(500, (e as Error).message);
    }
  }

  if (action === 'approve' || action === 'reject') {
    const stage = STAGES.find((s) => s.role === role);
    if (!stage) return fail(400, `不支持的签审动作：${role}/${action}`);
    if (!can(sessionRole, stage.perm)) {
      return fail(
        403,
        `当前角色「${ROLE_LABEL[sessionRole]}」不能签第 ${stage.no} 关（${stage.label}）`,
        `该关需要具备 ${stage.perm} 权限的岗位账号`
      );
    }
    try {
      const r = await signStage(supabaseAdmin(), params.id, stage.role, actor, action, comment);
      return NextResponse.json({ ok: true, actor, ...r });
    } catch (e) {
      if (e instanceof SignoffError) return fail(e.status, e.message, e.hint);
      return fail(500, (e as Error).message);
    }
  }

  return fail(400, `不支持的签审动作：${role}/${action}`);
}
