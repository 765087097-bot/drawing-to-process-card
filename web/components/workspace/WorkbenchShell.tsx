'use client';

import { useEffect, useState, type ReactNode } from 'react';

export type WorkbenchItem = { id: string; label: string; desc: string; badge?: number };
export type WorkbenchPanel = { id: string; node: ReactNode };

/**
 * 工作台三栏外壳（左：分区 / 中：当前工序 / 右：本轮批次与下一步）。
 *
 * 为什么不是一页往下堆：
 * 七个模块堆在一页，滚到指标就已经找不到自己在哪、也看不见「该做什么」。
 * 参照成熟工作台的骨架改成「一页 + 分区切换」：
 *   ① 左侧固定编号导航（01…07），当前项高亮，带待办角标；
 *   ② 中间只显示当前分区，顶部有「步骤 x/07 + 本页职责 + 上一环节/下一环节」；
 *   ③ 右侧常驻本轮批次进度、下一件该做的事、口径边界。
 * 切换是纯前端 hash，不刷新、不改路由，也不丢已填的表单与对话。
 */
export default function WorkbenchShell({
  items,
  panels,
  aside,
}: {
  items: WorkbenchItem[];
  panels: WorkbenchPanel[];
  aside: ReactNode;
}) {
  const first = items[0]?.id ?? '';
  const [active, setActive] = useState(first);

  useEffect(() => {
    const read = () => {
      const id = decodeURIComponent(window.location.hash.replace('#', ''));
      if (id && items.some((i) => i.id === id)) setActive(id);
      else setActive(first);
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, [items, first]);

  const index = Math.max(0, items.findIndex((i) => i.id === active));
  const current = items[index];
  const prev = items[index - 1];
  const next = items[index + 1];

  const go = (id: string) => {
    setActive(id);
    // replaceState 不产生历史记录，避免「返回」把一页里点过的分区逐个退回去
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', `#${id}`);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  return (
    <div className="grid gap-x-6 gap-y-4 lg:grid-cols-[190px_minmax(0,1fr)_290px]">
      {/* 左：分区 */}
      <aside className="lg:sticky lg:top-[72px] lg:self-start">
        <div className="flex items-center gap-2">
          <span className="text-[10.5px] font-medium uppercase tracking-[0.2em] text-slate-400">Workspace</span>
          <span className="h-px flex-1 bg-line" />
        </div>
        <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">图纸 → 工序卡 · 一条主线</p>

        <ol className="mt-3 flex gap-1 overflow-x-auto pb-1 lg:block lg:space-y-0.5 lg:overflow-visible lg:pb-0">
          {items.map((it, i) => {
            const on = it.id === active;
            return (
              <li key={it.id} className="shrink-0 lg:shrink">
                <button
                  type="button"
                  onClick={() => go(it.id)}
                  className={`group flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] transition ${
                    on ? 'bg-brand-soft text-brand' : 'text-slate-600 hover:bg-slate-100 hover:text-ink'
                  }`}
                  title={it.desc}
                >
                  <span
                    className={`w-5 shrink-0 tabular-nums text-[11px] ${
                      on ? 'text-brand' : 'text-slate-300 group-hover:text-slate-400'
                    }`}
                  >
                    {String(i + 1).padStart(2, '0')}
                  </span>
                  <span className={on ? 'font-medium' : ''}>{it.label}</span>
                  {typeof it.badge === 'number' && it.badge > 0 && (
                    <span className="ml-auto rounded-full bg-amber-100 px-1.5 text-[10px] font-medium tabular-nums text-amber-700">
                      {it.badge}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ol>
      </aside>

      {/* 中：当前工序 */}
      <div className="min-w-0">
        <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line pb-2.5">
          <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] tabular-nums text-slate-500">
            步骤 {String(index + 1).padStart(2, '0')} / {String(items.length).padStart(2, '0')}
          </span>
          <span className="text-[12px] text-slate-400">{current?.desc}</span>
          <div className="ml-auto flex items-center gap-1.5">
            {prev && (
              <button type="button" className="btn btn-sm" onClick={() => go(prev.id)}>
                ← {prev.label}
              </button>
            )}
            {next && (
              <button type="button" className="btn btn-sm" onClick={() => go(next.id)}>
                {next.label} →
              </button>
            )}
          </div>
        </div>

        {panels.map((p) => (
          <div key={p.id} hidden={p.id !== active}>
            {p.node}
          </div>
        ))}
      </div>

      {/* 右：本轮批次 + 下一步 */}
      <aside className="space-y-3 lg:sticky lg:top-[72px] lg:self-start">{aside}</aside>
    </div>
  );
}
