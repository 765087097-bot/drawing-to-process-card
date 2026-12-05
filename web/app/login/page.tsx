/**
 * 登录页（AUTH_MODE=password）。
 *
 * 视觉取向：工业软件的克制感——深色图面 + 细网格 + 等宽编号，右侧只留必要信息。
 * 不引第三方 UI 库：这页只有两个输入框，Tailwind 手写比装组件库更省事。
 * 表单仍是纯服务端 POST，不依赖 JS，断网/CDN 异常时照常能登。
 */
import { larkConfig } from '@/lib/auth/config';
import PasswordField from '@/components/PasswordField';

export const dynamic = 'force-dynamic';

const ERRORS: Record<string, string> = {
  'bad-credential': '账号或密码不对。请确认大小写与连接符，或向管理员要一份最新的账号表。',
  'no-accounts': '服务端没有配置任何账号（ACCOUNTS 为空），请联系管理员。',
};

const POINTS = [
  { k: '01', t: '字段可追溯', d: '每个值都带置信度与图面坐标，点得回原图' },
  { k: '02', t: '工序不臆造', d: '没有依据的参数一律标注「待工艺员确认」' },
  { k: '03', t: '签审留痕', d: '工艺员 → 审核员 → 主管，三级不可互替' },
];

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
    <div className="grid min-h-screen grid-cols-1 bg-[#fbfbfd] lg:grid-cols-[minmax(0,1.06fr)_minmax(0,0.94fr)]">
      {/* 左：品牌面 */}
      <section className="relative hidden overflow-hidden bg-[#0a0f1c] px-14 py-12 text-white lg:flex lg:flex-col">
        {/* 图面网格 + 一处冷光，模拟工程图纸的背景 */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-[0.5]"
          style={{
            backgroundImage:
              'linear-gradient(to right, rgba(255,255,255,0.045) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.045) 1px, transparent 1px)',
            backgroundSize: '56px 56px',
          }}
        />
        <div
          aria-hidden
          className="pointer-events-none absolute -left-32 -top-40 h-[520px] w-[520px] rounded-full"
          style={{ background: 'radial-gradient(circle, rgba(29,78,216,0.30), transparent 62%)' }}
        />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 h-40"
          style={{ background: 'linear-gradient(to top, rgba(10,15,28,0.9), transparent)' }}
        />

        <div className="relative flex items-center gap-3">
          <span className="grid h-9 w-9 place-items-center rounded-[7px] border border-white/20 bg-white/[0.06] text-[11px] font-semibold tracking-[0.05em] text-white/90">
            PC
          </span>
          <span className="leading-tight">
            <span className="block text-[13.5px] font-medium tracking-tight text-white/92">图纸 → 工序卡</span>
            <span className="mono block text-[9.5px] uppercase tracking-[0.24em] text-white/35">
              Drawing · Routing
            </span>
          </span>
        </div>

        <div className="relative my-auto max-w-[420px] py-14">
          <span className="mono block text-[10px] uppercase tracking-[0.3em] text-white/35">
            Flange · 法兰盘
          </span>
          <h1 className="mt-5 text-[34px] font-semibold leading-[1.28] tracking-[-0.02em]">
            图纸进来，
            <br />
            工序卡出去。
          </h1>
          <p className="mt-5 text-[13.5px] leading-[1.85] text-white/55">
            AI 读图、抽字段、按规则起草；工艺员逐项核对，三级签审后才生效。
            <br />
            未经人工确认的工序，不会被写入、也不会被下发。
          </p>

          <dl className="mt-11 border-t border-white/10">
            {POINTS.map((p) => (
              <div key={p.k} className="flex gap-4 border-b border-white/10 py-3.5">
                <dt className="mono w-6 shrink-0 pt-0.5 text-[10px] text-white/30">{p.k}</dt>
                <dd>
                  <p className="text-[12.5px] font-medium text-white/88">{p.t}</p>
                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-white/40">{p.d}</p>
                </dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="relative flex items-center gap-2 text-[10.5px] text-white/30">
          <span className="mono uppercase tracking-[0.18em]">Sign-off</span>
          <span className="text-white/20">·</span>
          <span className="text-white/45">工艺员</span>
          <span className="text-white/20">→</span>
          <span className="text-white/45">审核员</span>
          <span className="text-white/20">→</span>
          <span className="text-white/45">主管</span>
        </div>
      </section>

      {/* 右：表单 */}
      <section className="flex min-h-screen items-center justify-center px-6 py-12">
        <div className="w-full max-w-[364px]">
          {/* 窄屏时的品牌行 */}
          <div className="mb-9 flex items-center gap-2.5 lg:hidden">
            <span className="grid h-8 w-8 place-items-center rounded-[7px] bg-[#0a0f1c] text-[10.5px] font-semibold text-white">
              PC
            </span>
            <span className="text-[13px] font-medium tracking-tight text-[#0f172a]">图纸 → 工序卡</span>
          </div>

          <h2 className="text-[22px] font-semibold tracking-[-0.015em] text-[#0f172a]">登录</h2>
          <p className="mt-2 text-[12.5px] leading-relaxed text-slate-500">
            账号按岗位分配，登录状态保留 30 天。
          </p>

          <form action="/api/auth/login" method="post" className="mt-8 space-y-4">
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
            <div className="mt-3">
              <a
                href={`/api/auth/lark/login?next=${encodeURIComponent(next)}`}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-[10px] border border-slate-200 bg-white text-[13px] font-medium text-slate-700 transition hover:bg-slate-50"
              >
                使用飞书账号登录
              </a>
            </div>
          ) : null}

          <div className="mt-9 border-t border-slate-200/70 pt-5">
            <p className="text-[11.5px] leading-[1.9] text-slate-400">
              拿不到账号请向管理员索取账号表。角色权限由服务端校验，
              <br />
              界面里看不到的入口，手打链接也会被拦。
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
