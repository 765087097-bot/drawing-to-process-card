/**
 * 登录模式与飞书应用配置的集中读取。
 *
 * AUTH_MODE=demo：沿用演示期的 Basic Auth 门禁（账号来自 DEMO_USERS / ACCESS_PASSWORD）。
 * AUTH_MODE=lark：走飞书 OAuth，门禁由会话 cookie 决定，Basic Auth 自动停用。
 *
 * 这里刻意不抛错：`next build` 阶段没有这些变量也要能过。
 * 真正缺配置时，由调用方（login / callback 路由）给出可读的报错。
 */

export type AuthMode = 'demo' | 'lark' | 'password';

/** 飞书新版 OAuth 端点（自建应用，用户身份） */
export const LARK_AUTHORIZE_URL = 'https://open.feishu.cn/open-apis/authen/v1/authorize';
export const LARK_TOKEN_URL = 'https://open.feishu.cn/open-apis/authen/v2/oauth/token';
export const LARK_USERINFO_URL = 'https://open.feishu.cn/open-apis/authen/v1/user_info';

export const SESSION_COOKIE = 'pcs_session';
/**
 * 会话有效期（小时）。默认 8 小时（一个班次）；
 * 需要“随时随地上线”的场景由 SESSION_HOURS 环境变量放宽（例如 720 = 30 天）。
 */
export const DEFAULT_SESSION_HOURS = 8;

export function sessionHours(): number {
  const n = Number(process.env.SESSION_HOURS);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : DEFAULT_SESSION_HOURS;
}

/**
 * 三种模式：
 *   password —— 账号密码登录页（多人长期使用，当前生产用这个）
 *   lark     —— 飞书 OAuth
 *   demo     —— HTTP Basic Auth（演示期旧模式，默认）
 */
export function authMode(): AuthMode {
  const m = (process.env.AUTH_MODE ?? 'demo').trim().toLowerCase();
  if (m === 'lark') return 'lark';
  if (m === 'password') return 'password';
  return 'demo';
}

export interface LarkConfig {
  appId: string;
  appSecret: string;
  redirectUri: string;
  /** 三项齐全才算可用；缺一项时 login 路由会直接给出提示，而不是走到飞书报错 */
  configured: boolean;
}

export function larkConfig(): LarkConfig {
  const appId = (process.env.LARK_APP_ID ?? '').trim();
  const appSecret = (process.env.LARK_APP_SECRET ?? '').trim();
  const redirectUri = (process.env.LARK_REDIRECT_URI ?? '').trim();
  return { appId, appSecret, redirectUri, configured: Boolean(appId && appSecret && redirectUri) };
}

/**
 * 会话签名密钥。独立设置 SESSION_SECRET 最好；
 * 没设时退回 App Secret（同一个应用环境下不会外泄给第三方）。
 */
export function sessionSecret(): string {
  const explicit = (process.env.SESSION_SECRET ?? '').trim();
  if (explicit) return explicit;
  const { appSecret } = larkConfig();
  if (appSecret) return appSecret;
  return 'dev-only-insecure-session-secret';
}
