/**
 * 会话 cookie 的签发与校验（HMAC-SHA256 签名）。
 *
 * 为什么自己签而不引 JWT 库：只需要「短、防篡改、能过期」三件事，
 * 30 行 WebCrypto 就够了，还能同时跑在 Edge middleware 和 Node 路由里。
 *
 * token 形态：base64url(payload).base64url(sig)，payload 是 JSON。
 * 签名密钥来自 config.sessionSecret()，不写进代码。
 */
import { SESSION_COOKIE, sessionHours, sessionSecret } from './config';
import { type Role, isRole } from './roles';

export interface SessionUser {
  /** 飞书 open_id 或本地账号 id，作为唯一标识 */
  sub: string;
  /** 展示名（飞书里拿到的中文名 / 账号表里的显示名） */
  name: string;
  email?: string;
  /** 角色：决定能看什么、能做什么。由登录时写入，签名保护，客户端改不了 */
  role?: Role;
  /** 签发时间（秒） */
  iat: number;
  /** 过期时间（秒） */
  exp: number;
}

function b64urlEncode(input: Uint8Array): string {
  let raw = '';
  for (let i = 0; i < input.length; i += 1) raw += String.fromCharCode(input[i]);
  return btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(str: string): Uint8Array {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  const raw = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

async function hmac(data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(sessionSecret()),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return new Uint8Array(sig);
}

/** 定长比较，避免签名校验被时序攻击 */
function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function signSession(user: Omit<SessionUser, 'iat' | 'exp'>): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload: SessionUser = { ...user, iat: now, exp: now + sessionHours() * 3600 };
  const body = b64urlEncode(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = b64urlEncode(await hmac(body));
  return `${body}.${sig}`;
}

export async function verifySession(token: string | undefined): Promise<SessionUser | null> {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  let provided: Uint8Array;
  let payload: SessionUser;
  try {
    provided = b64urlDecode(sig);
    payload = JSON.parse(new TextDecoder().decode(b64urlDecode(body))) as SessionUser;
  } catch {
    return null;
  }
  const expected = await hmac(body);
  if (!equalBytes(provided, expected)) return null;
  if (!payload?.sub || !payload?.exp) return null;
  if (payload.exp <= Math.floor(Date.now() / 1000)) return null;
  // 角色必须是我们认识的枚举值，否则按访客处理（不信任客户端塞进来的任意值）
  if (payload.role !== undefined && !isRole(payload.role)) return null;
  return payload;
}

/** cookie 属性：HttpOnly 防 XSS 读走，SameSite=Lax 兼容飞书侧跳回来的 GET 回调 */
export function sessionCookieOptions(secure: boolean) {
  return {
    name: SESSION_COOKIE,
    httpOnly: true as const,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: sessionHours() * 3600,
    secure,
  };
}
