/**
 * OAuth state 的自签名方案。
 *
 * 为什么不用 cookie 存 state：实测本机 Edge 在 127.0.0.1 上把 login 路由下发的
 * cookie 丢了（回调里 cookie 为空），跨站策略一拦，登录链路就崩。
 * 改成把 next + 时间戳编进 state 并 HMAC 签名，回调只需验签，天然免疫 cookie 策略。
 *
 * state 形态：base64url({"n":next,"t":时间戳}) . base64url(HMAC)
 * 有效期 10 分钟，足以覆盖扫码 + 授权。
 */
import { sessionSecret } from './config';

const STATE_TTL_MS = 10 * 60 * 1000;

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

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function signState(next: string): Promise<string> {
  const body = b64urlEncode(
    new TextEncoder().encode(JSON.stringify({ n: next.startsWith('/') ? next : '/', t: Date.now() }))
  );
  return `${body}.${b64urlEncode(await hmac(body))}`;
}

export async function verifyState(state: string | null): Promise<{ next: string } | null> {
  if (!state) return null;
  const parts = state.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  try {
    const provided = b64urlDecode(sig);
    if (!equalBytes(provided, await hmac(body))) return null;
    const data = JSON.parse(new TextDecoder().decode(b64urlDecode(body))) as { n?: string; t?: number };
    if (typeof data.t !== 'number' || Date.now() - data.t > STATE_TTL_MS) return null;
    return { next: typeof data.n === 'string' && data.n.startsWith('/') ? data.n : '/' };
  } catch {
    return null;
  }
}
