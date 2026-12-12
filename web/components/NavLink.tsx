'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type MouseEvent } from 'react';

/**
 * 顶栏导航。
 *
 * 单页工作台里导航项大多是「/#分区」：在首页时只改 hash（工作台自己监听 hashchange
 * 切换分区，不刷新、不重载）；在卡片等子页面时交给 Link 跳回首页。
 * 高亮同时认 hash，滚到哪个分区顶栏就跟着亮哪个。
 */
export default function NavLink({ href, children }: { href: string; children: React.ReactNode }) {
  const pathname = usePathname() ?? '/';
  const [hash, setHash] = useState('');
  const [pathPart, targetHash] = href.split('#');
  const base = pathPart || '/';
  const onHome = pathname === '/';

  useEffect(() => {
    const read = () => setHash(window.location.hash.replace('#', ''));
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);

  const active = targetHash
    ? onHome && hash === targetHash
    : base === '/'
      ? onHome
      : pathname.startsWith(base);

  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!targetHash || !onHome) return;
    e.preventDefault();
    window.location.hash = targetHash;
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
