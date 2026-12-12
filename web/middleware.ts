import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, authMode } from './lib/auth/config';
import { verifySession } from './lib/auth/session';
import { type Role, type RolePerms, ROLE_LABEL, can } from './lib/auth/roles';

/**
 * 路径级权限规则：命中即要求该能力，角色不具备就 403。
 * 这里只管「要不要放行」，不管业务细节；更细的动作校验（例如签审角色必须与登录角色一致）
 * 放在对应接口内部，避免 middleware 变成业务逻辑的堆放处。
 */
const ROUTE_RULES: { test: RegExp; need: keyof RolePerms }[] = [
  { test: /^\/upload(?:$|\/)/, need: 'upload' },
  { test: /^\/api\/upload$/, need: 'upload' },
  { test: /^\/api\/drawings\/[^/]+\/parse$/, need: 'parse' },
  { test: /^\/drawings\/[^/]+\/review$/, need: 'reviewFields' },
  { test: /^\/api\/drawings\/[^/]+\/review$/, need: 'reviewFields' },
  { test: /^\/api\/drawings\/[^/]+\/generate$/, need: 'generate' },
  { test: /^\/drawings\/[^/]+\/card$/, need: 'viewCardDetail' },
  { test: /^\/drawings\/[^/]+\/clarify$/, need: 'viewCardDetail' },
  { test: /^\/api\/cards\/[^/]+\/revise$/, need: 'editCard' },
  { test: /^\/api\/cards\/[^/]+\/steps\/[^/]+$/, need: 'editCard' },
  { test: /^\/api\/cards\/[^/]+\/export$/, need: 'exportCard' },
  { test: /^\/cards\/[^/]+\/print$/, need: 'viewCardDetail' },
  { test: /^\/confirm(?:$|\/)/, need: 'reviewFields' },
  { test: /^\/metrics(?:$|\/)/, need: 'viewMetrics' },
  { test: /^\/corrections(?:$|\/)/, need: 'viewMetrics' },
  { test: /^\/api\/corrections\/analyze$/, need: 'viewMetrics' },
];

function forbidden(role: Role, path: string): NextResponse {
  if (path.startsWith('/api/')) {
    return NextResponse.json(
      { ok: false, role, roleLabel: ROLE_LABEL[role], message: `当前角色「${ROLE_LABEL[role]}」无权访问该接口` },
      { status: 403 }
    );
  }
  const html = `<!doctype html><meta charset="utf-8"><title>无权限</title>
<style>body{font:14px/1.8 system-ui,-apple-system,"Microsoft YaHei";margin:60px auto;max-width:640px;color:#222}
h1{font-size:18px;margin:0 0 10px}.tag{display:inline-block;background:#fff3e0;color:#b26a00;padding:2px 8px;border-radius:4px;font-size:12px}
a{color:#0b66c3}</style>
<h1>这个页面不在你的权限范围内</h1>
<span class="tag">当前角色：${ROLE_LABEL[role]}</span>
<p>该页面只对具备相应岗位权限的账号开放。需要查看请联系主管调整账号角色，或换用对应岗位的账号登录。</p>
<p><a href="/">返回工作台</a> · <a href="/api/auth/logout">退出登录</a></p>`;
  return new NextResponse(html, { status: 403, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

function guardByRole(req: NextRequest, role: Role): NextResponse | null {
  const path = req.nextUrl.pathname;
  for (const rule of ROUTE_RULES) {
    if (rule.test.test(path) && !can(role, rule.need)) return forbidden(role, path);
  }
  return null;
}

/**
 * 会话门禁（AUTH_MODE=lark 与 AUTH_MODE=password 共用）：
 *
 * 校验 HMAC 签名的会话 cookie（由 /api/auth/lark/callback 或 /api/auth/login 写入），
 * 未登录一律 302 到对应的登录入口。/api/auth/** 与 /login 自身放行，否则会死循环。
 * 校验通过后把登录人姓名写进 `x-demo-user`、角色写进 `x-demo-role`，页面侧直接读。
 */
async function sessionGate(req: NextRequest, loginPath: '/login' | '/api/auth/lark/login'): Promise<NextResponse> {
  const path = req.nextUrl.pathname;
  if (path.startsWith('/api/auth/') || path.startsWith('/login')) return NextResponse.next();
  // 健康检查必须免登录：外部监控拿不到会话 cookie，否则永远看不到服务死活。
  // 该接口只返回 ok/版本/时间，不吐任何业务数据。
  if (path === '/api/health') return NextResponse.next();

  // 本机识别工人（scripts/ocr-worker.mjs）凭 WORKER_KEY 直接调解析与出卡接口。
  // 只放行这两个路径；Vercel 上不配 WORKER_KEY，这条通道等于不存在。
  const workerKey = (process.env.WORKER_KEY ?? '').trim();
  if (
    workerKey &&
    req.headers.get('x-worker-key') === workerKey &&
    /^\/api\/drawings\/[^/]+\/(parse|generate)$/.test(path)
  ) {
    const headers = new Headers(req.headers);
    headers.set('x-demo-user', encodeURIComponent('本机工作站'));
    headers.set('x-demo-role', 'engineer');
    return NextResponse.next({ request: { headers } });
  }

  const user = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  if (!user) {
    const login = new URL(loginPath, req.url);
    login.searchParams.set('next', path + (req.nextUrl.search || ''));
    return NextResponse.redirect(login);
  }

  const role: Role = user.role ?? 'guest';
  const denied = guardByRole(req, role);
  if (denied) return denied;

  const headers = new Headers(req.headers);
  headers.delete('x-demo-user');
  headers.delete('x-demo-role');
  // HTTP 头只允许 Latin-1，登录人常带中文名 → 统一 URL 编码，页面侧再解码
  headers.set('x-demo-user', encodeURIComponent(user.name || user.sub));
  headers.set('x-demo-role', role);
  // 让 layout 知道当前路径：首页用左侧分区栏，其它页面才显示顶部模块导航
  headers.set('x-path', path);
  return NextResponse.next({ request: { headers } });
}

/**
 * 演示版访问门禁（HTTP Basic Auth）。
 *
 * 账号来源：
 *   1. DEMO_USERS：逗号分隔的 `用户名:口令`，用于演示时区分销售/工艺/审核/批准；
 *   2. ACCESS_USER / ACCESS_PASSWORD：单个共享账号，保留给旧链接和兜底。
 * 两者可同时存在；都不配置时直接放行（本地开发）。
 *
 * 登录人通过 `x-demo-user` 请求头传给页面与接口，由 currentUser() 读取。
 * 这个头不允许外部伪造：进入时会先被删除，再按认证结果写入。
 *
 * 注意：middleware 跑在 Edge runtime，不能用 node:crypto，这里只做明文字符串比对；
 * 口令只来自环境变量，不写进代码、不打进前端包。
 * 环境变量在构建时内联，修改账号后需要重新 `npm run build`。
 */

interface DemoAccount {
  id: string;
  pass: string;
}

function accounts(): DemoAccount[] {
  const list: DemoAccount[] = [];
  for (const item of (process.env.DEMO_USERS ?? '').split(',')) {
    const sep = item.indexOf(':');
    if (sep <= 0) continue;
    const id = item.slice(0, sep).trim();
    const pass = item.slice(sep + 1).trim();
    if (id && pass) list.push({ id, pass });
  }
  const shared = (process.env.ACCESS_PASSWORD ?? '').trim();
  if (shared) list.push({ id: (process.env.ACCESS_USER ?? 'guest').trim(), pass: shared });
  return list;
}

function unauthorized(): NextResponse {
  return new NextResponse('Unauthorized', {
    status: 401,
    headers: { 'WWW-Authenticate': 'Basic realm="process-card-demo"' },
  });
}

export async function middleware(req: NextRequest) {
  const mode = authMode();
  if (mode === 'lark') return sessionGate(req, '/api/auth/lark/login');
  if (mode === 'password') return sessionGate(req, '/login');

  const list = accounts();
  if (list.length === 0) return NextResponse.next();

  const auth = req.headers.get('authorization') ?? '';
  const [scheme, token] = auth.split(' ');
  if (scheme?.toLowerCase() !== 'basic' || !token) return unauthorized();

  let user: string | null = null;
  try {
    const decoded = atob(token);
    const sep = decoded.indexOf(':');
    if (sep > 0) {
      const id = decoded.slice(0, sep);
      const pass = decoded.slice(sep + 1);
      const hit = list.find((u) => u.id === id && u.pass === pass);
      if (hit) user = hit.id;
    }
  } catch {
    // 解码失败按未认证处理
  }
  if (!user) return unauthorized();

  const headers = new Headers(req.headers);
  headers.delete('x-demo-user');
  headers.set('x-demo-user', user);
  return NextResponse.next({ request: { headers } });
}

// 排除 Next 静态资源与图标，避免样式/脚本被门禁挡住
export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.svg|.*\\.png|.*\\.jpg).*)'],
};
