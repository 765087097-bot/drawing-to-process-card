/**
 * 登录页（AUTH_MODE=password）。
 *
 * 单栏居中：只有品牌行 + 表单，没有左侧宣传面。
 * 表单是纯服务端 POST 到 /api/auth/login，不依赖 JS。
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
    <div className="flex min-h-screen items-center justify-center bg-[#fbfbfd] px-6 py-14">
      <div className="w-full max-w-[368px]">
        {/* 品牌行 */}
        <div className="mb-11 flex items-center gap-2.5">
          <span className="grid h-8 w-8 place-items-center rounded-[7px] bg-[#0a0f1c] text-[10.5px] font-semibold tracking-[0.04em] text-white">
            PC
          </span>
          <span className="text-[13px] font-medium tracking-tight text-[#0f172a]">图纸 → 工序卡</span>
        </div>

        <h1 className="text-[26px] font-semibold tracking-[-0.02em] text-[#0f172a]">登录</h1>
        <p className="mt-2 text-[12.5px] leading-relaxed text-slate-500">账号按岗位分配，登录状态保留 30 天。</p>

        <form action="/api/auth/login" method="post" className="mt-9 space-y-4">
          <input type="hidden" name="next" value={next} />

          <div>
            <label htmlFor="id" className="block text-[12px] font-medium text-slate-600">
              账号
            </label>
            <input
              id="id"
              name="id"
              autoComplete="off"
              spellCheck={false}
              defaultValue={presetId}
              required
              autoFocus
              className="mt-2 h-11 w-full rounded-[10px] border border-slate-200 bg-white px-3.5 text-[13.5px] text-[#0f172a] shadow-[0_1px_2px_rgba(15,23,42,0.04)] outline-none transition placeholder:text-slate-300 hover:border-slate-300 focus:border-[#1d4ed8] focus:ring-4 focus:ring-[#1d4ed8]/10"
              placeholder="例如 engineer"
            />
          </div>

          <PasswordField />

          {error ? (
            <p
              role="alert"
              className="animate-fade-up flex items-start gap-2 rounded-[10px] border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12px] leading-relaxed text-rose-700"
            >
              <span aria-hidden className="mt-[3px] h-1.5 w-1.5 shrink-0 rounded-full bg-rose-500" />
              {error}
            </p>
          ) : null}

          <button
            type="submit"
            className="h-11 w-full rounded-[10px] bg-[#0f172a] text-[13.5px] font-medium text-white shadow-[0_8px_20px_-10px_rgba(15,23,42,0.55)] transition hover:bg-[#1b2438] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#0f172a]/15 active:translate-y-px"
          >
            登录
          </button>
        </form>

        {larkReady ? (
          <a
            href={`/api/auth/lark/login?next=${encodeURIComponent(next)}`}
            className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-[10px] border border-slate-200 bg-white text-[13px] font-medium text-slate-700 transition hover:bg-slate-50"
          >
            使用飞书账号登录
          </a>
        ) : null}

        <div className="mt-11 border-t border-slate-200/70 pt-5">
          <p className="text-[11.5px] leading-[1.9] text-slate-400">
            拿不到账号请向管理员索取账号表。角色权限由服务端校验，界面里看不到的入口，手打链接也会被拦。
          </p>
        </div>
      </div>
    </div>
  );
}
