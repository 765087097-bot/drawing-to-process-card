/**
 * 登录页（AUTH_MODE=password）。
 *
 * 服务端渲染的表单，POST 到 /api/auth/login。不引第三方 UI 库：
 * 这页只有两个输入框，Tailwind 手写比装组件库更省事，也少一个依赖面。
 */
import { larkConfig } from '@/lib/auth/config';
import PasswordField from '@/components/PasswordField';

export const dynamic = 'force-dynamic';

const ERRORS: Record<string, string> = {
  'bad-credential': '账号或密码不对。请确认大小写与连接符，或向管理员要一份最新的账号表。',
  'no-accounts': '服务端没有配置任何账号（ACCOUNTS 为空），请联系管理员。',
};

export default function LoginPage({
  searchParams,
}: {
  searchParams?: { error?: string; next?: string; id?: string };
}) {
  const error = searchParams?.error ? ERRORS[searchParams.error] : null;
  const next = searchParams?.next ?? '/';
  const presetId = searchParams?.id ?? '';
  const larkReady = larkConfig().configured;

  return (
    <div className="flex min-h-[calc(100vh-140px)] items-center justify-center py-6">
      <div className="grid w-full max-w-4xl overflow-hidden rounded-2xl border border-line bg-white shadow-pop lg:grid-cols-[1.05fr_1fr]">
        {/* 左：品牌与边界说明 */}
        <div className="relative hidden bg-gradient-to-br from-[#0b1224] via-[#15295c] to-[#1d4ed8] p-8 text-white lg:block">
          <div className="flex items-center gap-2.5">
            <span className="grid h-9 w-9 place-items-center rounded-lg bg-white/15 text-[13px] font-bold ring-1 ring-white/25">
              PC
            </span>
            <span className="text-[11px] uppercase tracking-[0.22em] text-white/60">Drawing to Routing</span>
          </div>
          <h1 className="mt-8 text-2xl font-semibold leading-snug tracking-tight">
            客户图纸 →
            <br />
            工序卡草稿
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-white/70">
            AI 负责读图、抽字段、按规则出草稿；人负责逐项核对与签审。任何一道工序卡未经人工确认都不会生效。
          </p>
          <ul className="mt-8 space-y-2.5 text-xs text-white/70">
            {[
              '每个字段都带置信度与图面坐标证据',
              '没有依据的工序一律标注「待工艺员确认」',
              '签审轨迹按岗位留痕，不能互相顶替',
            ].map((t) => (
              <li key={t} className="flex items-start gap-2">
                <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-white/50" />
                {t}
              </li>
            ))}
          </ul>
        </div>

        {/* 右：表单 */}
        <div className="p-7 sm:p-9">
          <div className="mb-6 lg:hidden">
            <h1 className="text-xl font-semibold tracking-tight">客户图纸 → 工序卡</h1>
            <p className="mt-1 text-sm text-muted">AI 只出草稿，人工确认后生效</p>
          </div>
          <h2 className="text-base font-semibold tracking-tight">登录</h2>
          <p className="mt-1 text-xs text-muted">账号按岗位分配，登录后 30 天内免重复登录</p>

          <form action="/api/auth/login" method="post" className="mt-6 space-y-4">
            <input type="hidden" name="next" value={next} />

            <div>
              <label className="block text-xs font-medium text-slate-600" htmlFor="id">
                账号
              </label>
              <input
                id="id"
                name="id"
                autoComplete="off"
                spellCheck={false}
                defaultValue={presetId}
                required
                className="field mt-1.5 !py-2"
                placeholder="例如 engineer"
              />
            </div>

            <PasswordField />

            {error ? (
              <p className="animate-fade-up rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                {error}
              </p>
            ) : null}

            <button type="submit" className="btn btn-primary w-full !py-2">
              登录
            </button>
          </form>

          {larkReady ? (
            <div className="mt-4 flex items-center gap-3">
              <span className="h-px flex-1 bg-line" />
              <span className="text-[10px] uppercase tracking-wider text-slate-400">或</span>
              <span className="h-px flex-1 bg-line" />
              <a
                className="text-sm text-brand hover:underline"
                href={`/api/auth/lark/login?next=${encodeURIComponent(next)}`}
              >
                飞书
              </a>
            </div>
          ) : null}

          <p className="mt-6 rounded-lg bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-500">
            拿不到账号：向管理员要最新账号表。换设备需重新登录；角色权限由服务端校验，界面看不到的入口即使手打链接也会被拦。
          </p>
        </div>
      </div>
    </div>
  );
}
