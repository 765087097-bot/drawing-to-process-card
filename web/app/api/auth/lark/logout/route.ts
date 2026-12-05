/** 登出：清掉会话 cookie 并回首页（lark 模式下首页会立刻再跳登录页，属于预期）。 */
import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE } from '@/lib/auth/config';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const res = NextResponse.redirect(new URL('/', req.url));
  res.cookies.delete(SESSION_COOKIE);
  return res;
}
