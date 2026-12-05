'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

export default function NavLink({ href, children }: { href: string; children: React.ReactNode }) {
  const pathname = usePathname() ?? '/';
  const active = href === '/' ? pathname === '/' : pathname.startsWith(href);
  return (
    <Link
      href={href}
      className={[
        'relative shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-sm transition',
        active ? 'bg-brand-soft font-medium text-brand' : 'text-slate-600 hover:bg-slate-100 hover:text-ink',
      ].join(' ')}
    >
      {children}
    </Link>
  );
}
