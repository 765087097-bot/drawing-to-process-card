/**
 * 飞书 OAuth 的两次网络往返：code → user_access_token → 用户信息。
 *
 * 用新版 v2/oauth/token（直接 client_id + client_secret + code，无需先换 app_access_token），
 * 少一跳，也避开 tenant_access_token 这条老链路的坑。
 *
 * 失败时把飞书返回的 code/msg 原样带出来，方便在日志里定位（10003/10014 这类码很有用）。
 */
import { LARK_TOKEN_URL, LARK_USERINFO_URL, larkConfig } from './config';

export interface LarkProfile {
  openId: string;
  name: string;
  email?: string;
}

interface TokenResponse {
  code?: number;
  msg?: string;
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

export class LarkAuthError extends Error {
  constructor(
    message: string,
    readonly stage: 'token' | 'userinfo',
    readonly detail?: unknown
  ) {
    super(message);
  }
}

export async function exchangeCodeForToken(code: string): Promise<string> {
  const { appId, appSecret, redirectUri } = larkConfig();
  const res = await fetch(LARK_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      client_id: appId,
      client_secret: appSecret,
      code,
      redirect_uri: redirectUri,
    }),
    // 飞书偶发慢响应，给足 15 秒，避免默认 0 超时行为
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let json: TokenResponse;
  try {
    json = JSON.parse(text) as TokenResponse;
  } catch {
    throw new LarkAuthError(`换 token 返回非 JSON（HTTP ${res.status}）`, 'token', text.slice(0, 400));
  }
  if (!json.access_token) {
    throw new LarkAuthError(
      `换 token 失败：${json.code ?? json.error ?? res.status} ${json.msg ?? json.error_description ?? ''}`.trim(),
      'token',
      json
    );
  }
  return json.access_token;
}

export async function fetchLarkProfile(userAccessToken: string): Promise<LarkProfile> {
  const res = await fetch(LARK_USERINFO_URL, {
    headers: { Authorization: `Bearer ${userAccessToken}` },
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let json: {
    code?: number;
    msg?: string;
    data?: { open_id?: string; name?: string; en_name?: string; email?: string; enterprise_email?: string };
    open_id?: string;
    name?: string;
  };
  try {
    json = JSON.parse(text);
  } catch {
    throw new LarkAuthError(`取用户信息返回非 JSON（HTTP ${res.status}）`, 'userinfo', text.slice(0, 400));
  }
  // 新版返回包了一层 data，老版是平铺，两种都兼容
  const d = json.data ?? json;
  const openId = (d as { open_id?: string }).open_id ?? '';
  if (!openId) {
    throw new LarkAuthError(
      `取用户信息失败：${json.code ?? res.status} ${json.msg ?? ''}`.trim(),
      'userinfo',
      json
    );
  }
  const name = (d as { name?: string }).name ?? (d as { en_name?: string }).en_name ?? openId;
  const email = (d as { enterprise_email?: string }).enterprise_email ?? (d as { email?: string }).email;
  return { openId, name, email };
}
