'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { MouseEvent } from 'react';

/**
 * 顶栏导航。
 *
 * 单页化之后导航项大多是「/ #分区」：在首页时直接平滑滚过去（不重载），
 * 在子页面（卡片详情、打印页等）时交给 Link 跳回首页，再由 SectionNav 按 hash 定位。
 */
export default function NavLink({ href, children }: { href: string; children: React.ReactNode }) {
  const pathname = usePathname() ?? '/';
  const [pathPart, hash] = href.split('#');
  const base = pathPart || '/';
  const onHome = pathname === '/';
  const active = hash ? false : base === '/' ? onHome : pathname.startsWith(base);

  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!hash || !onHome) return;
    const el = document.getElementById(hash);
    if (!el) return;
    e.preventDefault();
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <Link
      href={href}
      onClick={onClick}
      className={[
        'relative shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-sm transition',
        active ? 'bg-brand-soft font-medium text-brand' : 'text-slate-600 hover:bg-slate-100 hover:text-ink',
      ].join(' ')}
    >
      {children}
    </Link>
  );
}
