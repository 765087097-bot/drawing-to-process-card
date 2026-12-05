/** 通用登出（password / lark 两种会话模式都适用）：清 cookie 回登录页。 */
import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, authMode } from '@/lib/auth/config';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const res = NextResponse.redirect(new URL(authMode() === 'password' ? '/login' : '/', req.url));
  res.cookies.delete(SESSION_COOKIE);
  return res;
}
