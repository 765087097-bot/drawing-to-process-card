'use client';

import { useEffect, useState } from 'react';
import type { RailGroup } from '@/lib/workspace/nav';

/**
 * 单页工作台左栏：目录 + 锚点定位。
 *
 * 这里是「点了没反应」这个老问题的正解：
 * 每一项都是原生 `<a href="#id">`，不经过客户端路由、不发请求、不需要 hydration 才能生效；
 * JS 挂了也能跳，JS 正常时再用 IntersectionObserver 高亮当前所在模块。
 */
export default function WorkbenchRail({
  groups,
  footer,
  buildId,
}: {
  groups: RailGroup[];
  footer?: React.ReactNode;
  buildId?: string;
}) {
  // 初始不高亮任何一项：JS 没跑起来时宁可「都不亮」，也不要错误地常亮「01」
  const [active, setActive] = useState('');

  useEffect(() => {
    const ids = groups.flatMap((g) => g.items.map((i) => i.id));

    // 不用 IntersectionObserver：直接比每个分区的绝对位置，谁在视口上方就亮谁。
    // 好处是 hash 直达（/#metrics、/#chat）也能一次算对，不会停在「01」。
    const pick = () => {
      const line = window.scrollY + 120;
      let cur = ids[0];
      let best = -Infinity;
      for (const id of ids) {
        const el = document.getElementById(id);
        if (!el) continue;
        const top = el.getBoundingClientRect().top + window.scrollY;
        if (top <= line && top > best) {
          best = top;
          cur = id;
        }
      }
      // 滚到底时强制亮最后一块，避免最后一节太矮永远轮不到它
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 8) {
        cur = ids[ids.length - 1];
      }
      setActive(cur);
    };

    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        pick();
      });
    };

    pick();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('hashchange', onScroll);
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('hashchange', onScroll);
      window.removeEventListener('resize', onScroll);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [groups]);

  return (
    <aside className="flex h-full flex-col gap-3.5">
      <div className="flex items-center gap-2 px-1">
        <span className="text-[9.5px] font-semibold uppercase tracking-[0.2em] text-slate-300">Workspace</span>
        <span className="h-px flex-1 bg-line/70" />
      </div>

      {groups.map((g) => (
        <nav key={g.id} aria-label={g.title}>
          <div className="flex items-center gap-2 px-1">
            <span className="text-[10px] font-medium tracking-[0.08em] text-slate-400">{g.title}</span>
            <span className="h-px flex-1 bg-line/70" />
          </div>
          <ol className="mt-1 space-y-0.5">
            {g.items.map((it) => {
              const on = active === it.id;
              return (
                <li key={it.id}>
                  <a
                    href={`#${it.id}`}
                    title={it.hint}
                    aria-current={on ? 'location' : undefined}
                    onClick={() => setActive(it.id)}
                    className={`relative flex items-center gap-2 rounded-lg py-1.5 pl-2 pr-2 text-[12.5px] transition ${
                      on ? 'bg-white font-medium text-ink shadow-card' : 'text-slate-500 hover:bg-white/70 hover:text-ink'
                    }`}
                  >
                    {on && <span className="absolute inset-y-1.5 left-0 w-[2.5px] rounded-full bg-brand" aria-hidden />}
                    <span
                      className={`w-5 shrink-0 tabular-nums text-[10.5px] ${on ? 'text-brand' : 'text-slate-300'}`}
                    >
                      {it.num}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{it.label}</span>
                    {typeof it.badge === 'number' && it.badge > 0 && (
                      <span className="shrink-0 rounded-full bg-amber-100 px-1.5 text-[10px] font-medium tabular-nums text-amber-700">
                        {it.badge}
                      </span>
                    )}
                  </a>
                </li>
              );
            })}
          </ol>
        </nav>
      ))}

      <div className="mt-auto space-y-2">
        {footer}
        {buildId && (
          <p className="px-1 text-[10px] text-slate-300" title="浏览器显示的版本号与服务端一致，才是这一版">
            构建 {buildId}
          </p>
        )}
      </div>
    </aside>
  );
}
