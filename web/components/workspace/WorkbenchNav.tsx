'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';

export type WorkbenchNavItem = {
  href: string;
  label: string;
  num?: string;
  hint?: string;
  badge?: number;
};

export type WorkbenchNavGroup = {
  id: string;
  title: string;
  items: WorkbenchNavItem[];
};

/**
 * 工作台左栏：一条主线 + 治理工具 + 口径边界。
 *
 * 为什么用原生路由而不是 hash 切换：
 * 每个分区就是一条真实地址（/、/confirm、/metrics…），能收藏、能刷新、能分享，
 * 也不会把七个重量级区块全塞进首页导致 hydration 报错。
 * 高亮只认 pathname + 查询串，是纯展示逻辑，没有副作用。
 */
export default function WorkbenchNav({
  groups,
  footer,
}: {
  groups: WorkbenchNavGroup[];
  footer?: React.ReactNode;
}) {
  const pathname = usePathname() ?? '/';
  const sp = useSearchParams();

  const isActive = (item: WorkbenchNavItem) => {
    // 带上查询串的入口（如 /?dstatus=todo）要连查询一起比，避免「待识别」和「全部」同时亮
    if (item.href.includes('?')) {
      const [p, q] = item.href.split('?');
      if (pathname !== p) return false;
      const want = new URLSearchParams(q);
      for (const [k, v] of want.entries()) {
        if ((sp?.get(k) ?? '') !== v) return false;
      }
      return true;
    }
    return pathname === item.href;
  };

  return (
    <aside className="flex h-full flex-col gap-5">
      <div className="flex items-center gap-2">
        <span className="grid h-7 w-7 place-items-center rounded-lg bg-gradient-to-br from-brand to-accent text-[12px] font-bold text-white">
          PC
        </span>
        <div className="leading-tight">
          <span className="block text-[13px] font-semibold tracking-tight">图纸 → 工序卡</span>
          <span className="block text-[10px] text-slate-400">单一法兰盘 · 一条主线</span>
        </div>
      </div>

      {groups.map((g) => (
        <nav key={g.id} aria-label={g.title}>
          <div className="flex items-center gap-2 px-1">
            <span className="text-[10px] font-medium uppercase tracking-[0.16em] text-slate-400">{g.title}</span>
            <span className="h-px flex-1 bg-line" />
          </div>
          <ol className="mt-1.5 space-y-0.5">
            {g.items.map((it) => {
              const on = isActive(it);
              return (
                <li key={it.href}>
                  <Link
                    href={it.href}
                    title={it.hint}
                    aria-current={on ? 'page' : undefined}
                    className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] transition ${
                      on ? 'bg-brand-soft font-medium text-brand' : 'text-slate-600 hover:bg-slate-100 hover:text-ink'
                    }`}
                  >
                    {it.num && (
                      <span
                        className={`w-6 shrink-0 tabular-nums text-[11px] ${
                          on ? 'text-brand' : 'text-slate-300'
                        }`}
                      >
                        {it.num}
                      </span>
                    )}
                    <span className="min-w-0 flex-1 truncate">{it.label}</span>
                    {typeof it.badge === 'number' && it.badge > 0 && (
                      <span className="shrink-0 rounded-full bg-amber-100 px-1.5 text-[10px] font-medium tabular-nums text-amber-700">
                        {it.badge}
                      </span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ol>
        </nav>
      ))}

      {footer && <div className="mt-auto">{footer}</div>}
    </aside>
  );
}
