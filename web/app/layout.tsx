import type { Metadata } from 'next';
import Link from 'next/link';
import { headers } from 'next/headers';
import NavLink from '@/components/NavLink';
import SectionNav from '@/components/workspace/SectionNav';
import { workspaceSections } from '@/lib/workspace/sections';
import { currentRole, uploadEnabled } from '@/lib/env';
import { authMode } from '@/lib/auth/config';
import { ROLE_LABEL, can, type Role } from '@/lib/auth/roles';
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

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // middleware 只在认证通过后才写 x-demo-role；用它判断「已登录」，
  // 避免登录页也顶着一个角色徽章
  const roleHeader = headers().get('x-demo-role');
  const signedIn = Boolean(roleHeader) || authMode() === 'demo';
  const role = currentRole();

  // 未登录时只有登录页可见，顶栏与页脚整块让给登录页自己排版，
  // 避免「工作台/总控台」这类进不去的入口出现在门外。
  if (!signedIn) {
    return (
      <html lang="zh-CN">
        <body>{children}</body>
      </html>
    );
  }

  return (
    <html lang="zh-CN">
      <body>
        <header className="sticky top-0 z-40 border-b border-line bg-white/90 backdrop-blur">
          <div className="mx-auto flex max-w-[1400px] items-center gap-5 px-5 py-2.5">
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
            <nav className="flex min-w-0 items-center gap-1 overflow-x-auto">
              <NavLink href="/#drawings">图纸</NavLink>
              {can(role, 'reviewFields') && <NavLink href="/#confirm">待确认</NavLink>}
              {can(role, 'upload') && uploadEnabled() && <NavLink href="/#upload">上传图纸</NavLink>}
              {can(role, 'viewMetrics') && <NavLink href="/#metrics">指标看板</NavLink>}
              {can(role, 'viewMetrics') && <NavLink href="/#ledger">修正台账</NavLink>}
              <NavLink href="/#desk">总控台</NavLink>
              {can(role, 'viewCardDetail') && <NavLink href="/#chat">问答</NavLink>}
            </nav>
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
          {/* 第二行：单页工作台的分区锚点。放进 sticky header 里，滚到哪都点得到，
              也不需要在页面里再算一次吸顶偏移 */}
          <div className="border-t border-line/70 bg-white/75">
            <div className="mx-auto max-w-[1400px] px-5">
              <SectionNav items={workspaceSections(role)} />
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-[1400px] px-5 py-6">{children}</main>
        <footer className="mx-auto max-w-[1400px] px-5 pb-8 pt-2 text-[11px] text-slate-400">
          每张工序卡都留有人工签审轨迹：工艺员核对 → 审核员复核 → 主管批准锁定。
        </footer>
      </body>
    </html>
  );
}
