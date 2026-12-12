'use client';

import { useEffect, useState } from 'react';

export type NavItem = { id: string; label: string; hint?: string };

/**
 * 单页工作台的分区导航。
 *
 * 一页把所有模块串起来之后，「现在看到的是哪一块」必须随时可见，
 * 否则滚到中间就迷路了。所以这里做两件事：
 *   ① 点击平滑滚到分区（不改 URL 历史，避免刷一堆 hash）；
 *   ② 滚动时按视口高亮当前分区（IntersectionObserver，不监听 scroll）。
 */
export default function SectionNav({ items }: { items: NavItem[] }) {
  const [active, setActive] = useState(items[0]?.id ?? '');
  // 旧地址（/confirm、/chat…）只渲染一块分区，没有这些锚点，第二行导航就不该出现
  const [present, setPresent] = useState(true);
  const key = items.map((i) => i.id).join(',');

  useEffect(() => {
    const found = items.filter((i) => document.getElementById(i.id));
    if (found.length === 0) {
      setPresent(false);
      return;
    }
    setPresent(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    const els = items
      .map((i) => document.getElementById(i.id))
      .filter((el): el is HTMLElement => Boolean(el));
    if (els.length === 0) return;

    const obs = new IntersectionObserver(
      (entries) => {
        const shown = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (shown[0]) setActive(shown[0].target.id);
      },
      // 顶部留出吸顶导航的高度，底部收窄，避免相邻两块同时算「可见」
      { rootMargin: '-140px 0px -55% 0px', threshold: [0, 0.05] }
    );
    els.forEach((el) => obs.observe(el));
    return () => obs.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    // 从卡片页 / 顶栏带 hash 跳回来时，浏览器不一定会自己滚到那块，这里补一次
    const hash = decodeURIComponent(window.location.hash.replace('#', ''));
    if (!hash) return;
    const el = document.getElementById(hash);
    if (!el) return;
    setActive(hash);
    const t = window.setTimeout(() => el.scrollIntoView({ block: 'start' }), 60);
    return () => window.clearTimeout(t);
  }, []);

  const jump = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setActive(id);
  };

  if (!present) return null;

  return (
    <div className="flex items-center gap-1 overflow-x-auto py-1.5">
      {items.map((it) => {
        const on = it.id === active;
        return (
          <button
            key={it.id}
            type="button"
            onClick={() => jump(it.id)}
            className={`whitespace-nowrap rounded-lg px-2.5 py-1 text-[12.5px] transition ${
              on
                ? 'bg-brand-soft font-medium text-brand'
                : 'text-slate-500 hover:bg-slate-100 hover:text-ink'
            }`}
            title={it.hint}
          >
            {it.label}
          </button>
        );
      })}
      <span className="ml-auto hidden shrink-0 pl-3 text-[11px] text-slate-400 lg:inline">
        一页到底 · 点分区可跳转
      </span>
    </div>
  );
}
