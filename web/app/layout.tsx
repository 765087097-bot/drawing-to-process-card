import type { Metadata } from 'next';
import Link from 'next/link';
import { headers } from 'next/headers';
import WorkbenchRail from '@/components/workspace/WorkbenchRail';
import { currentRole } from '@/lib/env';
import { authMode } from '@/lib/auth/config';
import { ROLE_LABEL, type Role } from '@/lib/auth/roles';
import { workbenchRail } from '@/lib/workspace/nav';
import { getWorkspaceStats } from '@/lib/workspace/stats';
import './globals.css';

export const metadata: Metadata = {
  title: '客户图纸识别 · 工序卡草稿',
  description: 'AI 只出草稿，确认必须由人完成',
};

const ROLE_STYLE: Record<Role, string> = {
  sales: 'border-sky-200 bg-sky-50 text-sky-700',
  doc_control: 'border-cyan-200 bg-cyan-50 text-cyan-700',
  engineer: 'border-indigo-200 bg-indigo-50 text-indigo-700',
  reviewer: 'border-amber-200 bg-amber-50 text-amber-700',
  quality: 'border-rose-200 bg-rose-50 text-rose-700',
  approver: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  guest: 'border-slate-200 bg-slate-50 text-slate-600',
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // middleware 只在认证通过后才写 x-demo-role；用它判断「已登录」，
  // 避免登录页也顶着一个角色徽章
  const roleHeader = headers().get('x-demo-role');
  const signedIn = Boolean(roleHeader) || authMode() === 'demo';
  const path = headers().get('x-path') ?? '/';
  const role = currentRole();

  // 未登录时只有登录页可见，顶栏与页脚整块让给登录页自己排版
  if (!signedIn) {
    return (
      <html lang="zh-CN">
        <body>{children}</body>
      </html>
    );
  }

  // 工作台只有一张台面（/）；详情页（图纸核对、工序卡、打印）单独排版
  const onWorkbench = path === '/';
  const stats = await getWorkspaceStats();
  const groups = workbenchRail(role, stats.pending);
  const buildId = (process.env.NEXT_PUBLIC_BUILD_ID ?? 'dev').toString().slice(0, 12);

  const footer = (
    <div className="rounded-lg border border-dashed border-line bg-slate-50/60 p-2.5 text-[10.5px] leading-relaxed text-slate-500">
      <p className="font-medium text-slate-600">口径边界</p>
      <ul className="mt-1 space-y-0.5">
        <li>· AI 只出草稿，签审只认登录人；</li>
        <li>· 图上读不到的值留空标「待核」，不猜；</li>
        <li>· 工时按《口径 v2》，宽放只乘五类车削。</li>
      </ul>
    </div>
  );

  return (
    <html lang="zh-CN">
      <body>
        <header className="sticky top-0 z-40 border-b border-line bg-white/90 backdrop-blur">
          <div className="mx-auto flex max-w-[1560px] items-center gap-5 px-5 py-2.5">
            <Link href="/" className="flex shrink-0 items-center gap-2.5">
              <span className="grid h-8 w-8 place-items-center rounded-lg bg-gradient-to-br from-brand to-accent text-[13px] font-bold text-white shadow-card">
                PC
              </span>
              <span className="whitespace-nowrap leading-tight">
                <span className="block text-[15px] font-semibold tracking-tight">图纸 → 工序卡</span>
                <span className="hidden text-[10px] uppercase tracking-[0.14em] text-slate-400 sm:block">
                  Drawing to Routing
                </span>
              </span>
            </Link>

            {!onWorkbench && (
              <Link
                href="/"
                className="whitespace-nowrap rounded-lg px-2.5 py-1.5 text-sm text-slate-600 transition hover:bg-slate-100 hover:text-ink"
              >
                ← 返回工作台
              </Link>
            )}

            <div className="ml-auto flex shrink-0 items-center gap-2">
              <span className="hidden whitespace-nowrap rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] text-slate-500 lg:inline">
                AI 自动跑到待确认 · 人工拍板后生效
              </span>
              {signedIn && (
                <>
                  <span
                    className={`whitespace-nowrap rounded-lg border px-2.5 py-1 text-xs font-medium ${ROLE_STYLE[role]}`}
                  >
                    {ROLE_LABEL[role]}
                  </span>
                  <a
                    href="/api/auth/logout"
                    className="whitespace-nowrap rounded-lg px-2 py-1 text-xs text-slate-400 transition hover:bg-slate-100 hover:text-ink"
                  >
                    退出
                  </a>
                </>
              )}
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-[1560px] px-5 py-5">
          {onWorkbench ? (
            <>
              {/* 窄窗口：左栏改成一排横向目录，别占掉整屏高度 */}
              <div className="-mx-1 mb-3 overflow-x-auto min-[720px]:hidden">
                <div className="flex gap-1.5 px-1">
                  {groups.flatMap((g) => g.items).map((it) => (
                    <a
                      key={it.id}
                      href={`#${it.id}`}
                      className="whitespace-nowrap rounded-full border border-line bg-white px-3 py-1 text-[12px] text-slate-600"
                    >
                      <span className="mr-1 tabular-nums text-slate-300">{it.num}</span>
                      {it.label}
                    </a>
                  ))}
                </div>
              </div>

              <div className="min-[720px]:grid min-[720px]:grid-cols-[168px_minmax(0,1fr)] min-[720px]:gap-5 xl:grid-cols-[206px_minmax(0,1fr)] xl:gap-6">
                <div className="hidden min-[720px]:sticky min-[720px]:top-[64px] min-[720px]:block min-[720px]:h-[calc(100vh-76px)] min-[720px]:self-start min-[720px]:overflow-y-auto min-[720px]:pr-1">
                  <WorkbenchRail groups={groups} footer={footer} buildId={buildId} />
                </div>
                <div className="min-w-0 max-w-[1240px]">{children}</div>
              </div>
            </>
          ) : (
            children
          )}
        </main>

        <footer className="mx-auto max-w-[1560px] px-5 pb-8 pt-2 text-[11px] text-slate-400">
          每张工序卡都留有人工签审轨迹：工艺员核对 → 审核员复核 → 主管批准锁定。
        </footer>
      </body>
    </html>
  );
}
