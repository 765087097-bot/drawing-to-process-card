import type { Metadata } from 'next';
import Link from 'next/link';
import { headers } from 'next/headers';
import { currentRole } from '@/lib/env';
import { authMode } from '@/lib/auth/config';
import { ROLE_LABEL, type Role } from '@/lib/auth/roles';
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

  // 工作台只有一张台面（/）：整屏三栏，屏内不滚；详情页单独排版
  const onWorkbench = path === '/';

  return (
    <html lang="zh-CN">
      <body className={onWorkbench ? 'overflow-hidden' : undefined}>
        <header className="z-40 flex h-[53px] shrink-0 items-center border-b border-line bg-white/90 backdrop-blur">
          <div className="mx-auto flex w-full max-w-[1720px] items-center gap-4 px-4">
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
              <span className="hidden whitespace-nowrap rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] text-slate-500 xl:inline">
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

        {onWorkbench ? (
          <main className="h-[calc(100vh-53px)] overflow-hidden">
            <div className="mx-auto h-full max-w-[1720px] p-3">{children}</div>
          </main>
        ) : (
          <>
            <main className="mx-auto max-w-[1560px] px-5 py-5">{children}</main>
            <footer className="mx-auto max-w-[1560px] px-5 pb-8 pt-2 text-[11px] text-slate-400">
              每张工序卡都留有人工签审轨迹：工艺员核对 → 审核员复核 → 主管批准锁定。
            </footer>
          </>
        )}
      </body>
    </html>
  );
}
