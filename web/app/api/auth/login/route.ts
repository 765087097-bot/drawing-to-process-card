/**
 * 账号密码登录：表单 POST 进来，校验通过就签发会话 cookie 并回到 next。
 *
 * 为什么用服务端表单而不是前端 fetch：登录页即使浏览器禁用 JS 也能用；
 * 而且凭据只在一次 POST 里出现，不会被前端代码缓存进 localStorage。
 */
import { NextRequest, NextResponse } from 'next/server';
import { authMode } from '@/lib/auth/config';
import { accounts, verifyAccount } from '@/lib/auth/accounts';
import { sessionCookieOptions, signSession } from '@/lib/auth/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 只接受站内相对路径，防开放重定向（//evil.com 也要挡住） */
function safeNext(raw: string): string {
  if (!raw.startsWith('/') || raw.startsWith('//')) return '/';
  return raw;
}

export async function POST(req: NextRequest) {
  if (authMode() !== 'password') {
    return NextResponse.json(
      { ok: false, message: '当前 AUTH_MODE 不是 password，账号登录未启用' },
      { status: 404 }
    );
  }

  const form = await req.formData();
  const id = String(form.get('id') ?? '').trim();
  const password = String(form.get('password') ?? '');
  const next = safeNext(String(form.get('next') ?? '/'));

  if (accounts().length === 0) {
    return NextResponse.redirect(
      new URL('/login?error=no-accounts', req.url),
      { status: 303 }
    );
  }

  const account = verifyAccount(id, password);
  if (!account) {
    const back = new URL('/login', req.url);
    back.searchParams.set('error', 'bad-credential');
    if (next !== '/') back.searchParams.set('next', next);
    if (id) back.searchParams.set('id', id);
    return NextResponse.redirect(back, { status: 303 });
  }

  const token = await signSession({ sub: account.id, name: account.name, role: account.role });
  const res = NextResponse.redirect(new URL(next, req.url), { status: 303 });
  const secure = req.nextUrl.protocol === 'https:';
  res.cookies.set({ ...sessionCookieOptions(secure), value: token });
  return res;
}

/** 直接 GET 这个地址时给出明确提示，而不是 405 空白页 */
export async function GET(req: NextRequest) {
  return NextResponse.redirect(new URL('/login', req.url), { status: 303 });
}
