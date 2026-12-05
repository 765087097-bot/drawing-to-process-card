/**
 * 发起飞书 OAuth：state 自带签名（内含 next 与时间戳），不依赖 cookie。
 * 缘由见 lib/auth/state.ts —— 本机 Edge 会丢弃 127.0.0.1 上 login 路由下发的 cookie。
 */
import { NextRequest, NextResponse } from 'next/server';
import { LARK_AUTHORIZE_URL, authMode, larkConfig } from '@/lib/auth/config';
import { signState } from '@/lib/auth/state';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  // password 模式下飞书作为可选登录方式；只有 demo（Basic Auth）模式才禁用
  if (authMode() === 'demo') {
    return NextResponse.json(
      { error: '当前 AUTH_MODE 是 demo（HTTP Basic Auth），飞书登录未启用', authMode: authMode() },
      { status: 400 }
    );
  }
  const config = larkConfig();
  if (!config.configured) {
    return NextResponse.json(
      { error: '缺少 LARK_APP_ID / LARK_APP_SECRET / LARK_REDIRECT_URI' },
      { status: 500 }
    );
  }

  const next = req.nextUrl.searchParams.get('next') ?? '/';
  const state = await signState(next);

  const authorize = new URL(LARK_AUTHORIZE_URL);
  authorize.searchParams.set('app_id', config.appId);
  authorize.searchParams.set('redirect_uri', config.redirectUri);
  authorize.searchParams.set('state', state);
  return NextResponse.redirect(authorize.toString());
}
