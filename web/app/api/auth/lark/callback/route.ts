/**
 * 飞书 OAuth 回调：校验 state → code 换 user_access_token → 取用户信息 → 写会话 cookie。
 * 任一步失败都返回可读的错误页，把飞书的原始 code/msg 带出来（排查 10003 这类码时很关键）。
 */
import { NextRequest, NextResponse } from 'next/server';
import { authMode, larkConfig } from '@/lib/auth/config';
import { LarkAuthError, exchangeCodeForToken, fetchLarkProfile } from '@/lib/auth/lark';
import { sessionCookieOptions, signSession } from '@/lib/auth/session';
import { verifyState } from '@/lib/auth/state';

export const runtime = 'nodejs';

function fail(title: string, detail: string, stage: string) {
  const html = `<!doctype html><meta charset="utf-8"><title>飞书登录失败</title>
<style>body{font:14px/1.7 system-ui,-apple-system,"Microsoft YaHei";margin:40px auto;max-width:720px;color:#222}
h1{font-size:18px;margin:0 0 12px}.tag{display:inline-block;background:#fdecea;color:#b3261e;padding:2px 8px;border-radius:4px;font-size:12px}
pre{background:#f6f7f8;border:1px solid #e5e6eb;padding:12px;border-radius:6px;white-space:pre-wrap;word-break:break-all}
a{color:#0b66c3}</style>
<h1>飞书登录失败</h1><span class="tag">${stage}</span>
<p>${title}</p><pre>${detail.replace(/</g, '&lt;')}</pre>
<p><a href="/api/auth/lark/login">重新登录</a></p>`;
  return new NextResponse(html, { status: 502, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

export async function GET(req: NextRequest) {
  if (authMode() === 'demo') {
    return NextResponse.json({ error: '当前 AUTH_MODE 是 demo（Basic Auth），不走飞书回调' }, { status: 400 });
  }
  const config = larkConfig();
  if (!config.configured) {
    return fail('服务端缺少飞书应用配置', 'LARK_APP_ID / LARK_APP_SECRET / LARK_REDIRECT_URI 未填齐', 'config');
  }

  const code = req.nextUrl.searchParams.get('code');
  const state = req.nextUrl.searchParams.get('state');
  if (!code) {
    return fail('回调缺少 code', `飞书返回参数：${req.nextUrl.search}`, 'callback');
  }
  // state 自带签名：验签 + 10 分钟有效期，不依赖 cookie（本机 Edge 会丢 127.0.0.1 的 cookie）
  const stateInfo = await verifyState(state);
  if (!stateInfo) {
    return fail('state 校验不通过', `state=${(state ?? '(空)').slice(0, 40)}… 签名无效或已超时`, 'state');
  }

  try {
    const accessToken = await exchangeCodeForToken(code);
    const profile = await fetchLarkProfile(accessToken);
    const token = await signSession({
      sub: profile.openId,
      name: profile.name,
      email: profile.email,
      // 飞书登录人还没分配岗位 → 访客（只能看列表）。要给他权限就在 ACCOUNTS 里按 open_id 建一条
      role: 'guest' as const,
    });

    const next = stateInfo.next;
    const res = NextResponse.redirect(new URL(next, req.url));
    const secure = req.nextUrl.protocol === 'https:';
    res.cookies.set({ ...sessionCookieOptions(secure), value: token });
    return res;
  } catch (e) {
    if (e instanceof LarkAuthError) {
      return fail(e.message, JSON.stringify(e.detail ?? {}, null, 2), e.stage === 'token' ? 'token 换取' : '用户信息');
    }
    return fail('未知错误', String(e), 'unknown');
  }
}
