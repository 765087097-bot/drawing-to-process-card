'use client';

import { useEffect, useRef, useState } from 'react';
import type { PanelId, RailGroup } from '@/lib/workspace/nav';

/**
 * 三栏工作台：一张台面，屏内不滚整页。
 *
 *  左栏   —— 目录，点击只切中间/右侧；
 *  中间   —— 上传图纸 + 进展 + 图纸清单，内部滚动；
 *  右侧   —— 上半是待确认/总控台/指标/台账（按点击切换），下半是 AI 问答。
 *
 * 三栏宽度可拖动（分隔条），宽度记在 localStorage，刷新后保持。
 * 左栏点击为什么可靠：中间是 scrollTo、右侧是 useState，都不经过路由。
 */

const LS_KEY = 'workbench.layout.v2';
const DEFAULTS = { left: 188, right: 452 };
const MIN_LEFT = 148;
const MAX_LEFT = 340;
const MIN_RIGHT = 340;
const MAX_RIGHT = 760;
const MIN_CENTER = 430;
const WIDE_AT = 1240;
const HANDLE = 10;

/** 把用户拖到的宽度夹进合法区间：先保中间至少 430，再依次压右栏、左栏 */
function clampLayout(next: { left: number; right: number }, containerW: number) {
  const avail = containerW - HANDLE * 2 - MIN_CENTER;
  let left = Math.min(MAX_LEFT, Math.max(MIN_LEFT, next.left));
  let right = Math.min(MAX_RIGHT, Math.max(MIN_RIGHT, next.right));
  if (left + right > avail) {
    const over = left + right - avail;
    const takeRight = Math.min(over, right - MIN_RIGHT);
    right -= takeRight;
    left = Math.max(MIN_LEFT, left - (over - takeRight));
  }
  return { left: Math.round(left), right: Math.round(right) };
}

export default function WorkbenchShell({
  groups,
  footer,
  buildId,
  center,
  panels,
  chat,
  defaultPanel,
}: {
  groups: RailGroup[];
  footer?: React.ReactNode;
  buildId?: string;
  center: React.ReactNode;
  panels: Partial<Record<PanelId, React.ReactNode>>;
  chat: React.ReactNode;
  defaultPanel: PanelId;
}) {
  const [panel, setPanel] = useState<PanelId>(defaultPanel);
  const [centerActive, setCenterActive] = useState('upload');
  const [layout, setLayout] = useState(DEFAULTS);
  const [wide, setWide] = useState(true);
  const [drag, setDrag] = useState<null | 'left' | 'right'>(null);

  const shellRef = useRef<HTMLDivElement>(null);
  const centerRef = useRef<HTMLDivElement>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ x: number; base: { left: number; right: number }; width: number } | null>(null);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const save = (next: { left: number; right: number }) => {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(next));
    } catch {
      /* 隐私模式下写不进去，不影响当次使用 */
    }
  };

  // 读回上次的宽度，并按当前屏宽夹一次
  useEffect(() => {
    let stored: { left: number; right: number } | null = null;
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (raw) {
        const v = JSON.parse(raw);
        if (typeof v?.left === 'number' && typeof v?.right === 'number') stored = { left: v.left, right: v.right };
      }
    } catch {
      stored = null;
    }
    const w = shellRef.current?.clientWidth || window.innerWidth;
    setLayout(clampLayout(stored ?? DEFAULTS, w));
  }, []);

  // 窗口变宽变窄时重夹，避免三栏挤爆中间
  useEffect(() => {
    const el = shellRef.current;
    if (!el) return;
    const apply = () => {
      const w = el.clientWidth || window.innerWidth;
      setWide(w >= WIDE_AT);
      setLayout((cur) => {
        const next = clampLayout(cur, w);
        return next.left === cur.left && next.right === cur.right ? cur : next;
      });
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 拖动：按下取起点，移动按基准宽度算，松开落库
  useEffect(() => {
    if (!drag) return;
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = e.clientX - d.x;
      const raw =
        drag === 'left'
          ? { left: d.base.left + dx, right: d.base.right }
          : { left: d.base.left, right: d.base.right - dx };
      setLayout(clampLayout(raw, d.width));
    };
    const onUp = () => {
      setDrag(null);
      dragRef.current = null;
      save(layoutRef.current);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };
  }, [drag]);

  function startDrag(side: 'left' | 'right') {
    return (e: React.PointerEvent) => {
      const el = shellRef.current;
      if (!el) return;
      e.preventDefault();
      dragRef.current = { x: e.clientX, base: layoutRef.current, width: el.clientWidth };
      setDrag(side);
    };
  }

  function nudge(side: 'left' | 'right', delta: number) {
    const el = shellRef.current;
    const w = el?.clientWidth || window.innerWidth;
    const cur = layoutRef.current;
    const raw =
      side === 'left' ? { left: cur.left + delta, right: cur.right } : { left: cur.left, right: cur.right - delta };
    const next = clampLayout(raw, w);
    setLayout(next);
    save(next);
  }

  function resetLayout() {
    const w = shellRef.current?.clientWidth || window.innerWidth;
    const next = clampLayout(DEFAULTS, w);
    setLayout(next);
    save(next);
  }

  function goCenter(id: string) {
    setCenterActive(id);
    const container = centerRef.current;
    const sec = document.getElementById(id);
    if (container && sec) {
      const top = container.scrollTop + (sec.getBoundingClientRect().top - container.getBoundingClientRect().top) - 12;
      container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    }
  }

  function focusChat() {
    const input = chatRef.current?.querySelector('textarea');
    input?.focus();
  }

  function activate(it: RailGroup['items'][number]) {
    if (it.target === 'center') goCenter(it.id);
    else if (it.target === 'panel' && it.panel) setPanel(it.panel);
    else focusChat();
  }

  const isActive = (target: string, panelId?: string) => {
    if (target === 'center') return centerActive === panelId;
    if (target === 'panel') return panel === panelId;
    return false;
  };

  const rail = (
    <aside className="flex min-h-0 min-w-0 flex-col gap-3.5 overflow-y-auto rounded-xl border border-line bg-white p-3">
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
              const on = isActive(it.target, it.panel);
              return (
                <li key={it.id}>
                  <button
                    type="button"
                    title={it.hint}
                    onClick={() => activate(it)}
                    className={`relative flex w-full items-center gap-2 rounded-lg py-1.5 pl-2 pr-2 text-left text-[12.5px] transition ${
                      on ? 'bg-brand-soft font-medium text-brand' : 'text-slate-600 hover:bg-slate-50 hover:text-ink'
                    }`}
                  >
                    {on && <span className="absolute inset-y-1.5 left-0 w-[2.5px] rounded-full bg-brand" aria-hidden />}
                    <span className={`w-5 shrink-0 tabular-nums text-[10.5px] ${on ? 'text-brand' : 'text-slate-300'}`}>
                      {it.num}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{it.label}</span>
                    {typeof it.badge === 'number' && it.badge > 0 && (
                      <span className="shrink-0 rounded-full bg-amber-100 px-1.5 text-[10px] font-medium tabular-nums text-amber-700">
                        {it.badge}
                      </span>
                    )}
                  </button>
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

  const chips = (
    <div className="flex shrink-0 gap-1.5 overflow-x-auto pb-1">
      {groups.flatMap((g) => g.items).map((it) => (
        <button
          key={it.id}
          type="button"
          onClick={() => activate(it)}
          className="shrink-0 whitespace-nowrap rounded-full border border-line bg-white px-3 py-1 text-[12px] text-slate-600"
        >
          <span className="mr-1 tabular-nums text-slate-300">{it.num}</span>
          {it.label}
        </button>
      ))}
    </div>
  );

  const centerPane = (
    <div ref={centerRef} className="min-h-0 min-w-0 overflow-y-auto">
      {center}
    </div>
  );

  const rightPane = (
    <div className="flex min-h-0 min-w-0 flex-col gap-3">
      <div className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-line bg-white p-3">
        {panels[panel] ?? <EmptyPanel />}
      </div>
      <div ref={chatRef} className="h-[42%] min-h-[300px] shrink-0">
        {chat}
      </div>
    </div>
  );

  const handle = (side: 'left' | 'right') => (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={side === 'left' ? '拖动调整左栏宽度' : '拖动调整右栏宽度'}
      tabIndex={0}
      title="拖动调整宽度 · 双击复位"
      onPointerDown={startDrag(side)}
      onDoubleClick={resetLayout}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') nudge(side, -16);
        else if (e.key === 'ArrowRight') nudge(side, 16);
        else if (e.key === 'Enter') resetLayout();
        else return;
        e.preventDefault();
      }}
      className={`group flex cursor-col-resize touch-none select-none items-center justify-center rounded-full outline-none transition ${
        drag === side ? 'bg-brand/10' : 'hover:bg-slate-100 focus-visible:bg-brand/10'
      }`}
    >
      <span
        aria-hidden
        className={`h-12 w-[3px] rounded-full transition ${
          drag === side ? 'bg-brand' : 'bg-slate-200 group-hover:bg-slate-300'
        }`}
      />
    </div>
  );

  return (
    <div ref={shellRef} className="h-full min-h-0">
      {wide ? (
        <div
          className="grid h-full min-h-0"
          style={{ gridTemplateColumns: `${layout.left}px ${HANDLE}px minmax(0,1fr) ${HANDLE}px ${layout.right}px` }}
        >
          {rail}
          {handle('left')}
          {centerPane}
          {handle('right')}
          {rightPane}
        </div>
      ) : (
        <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto">
          {chips}
          {centerPane}
          {rightPane}
        </div>
      )}
    </div>
  );
}

function EmptyPanel() {
  return (
    <div className="grid h-full place-items-center text-center">
      <div className="space-y-1">
        <p className="text-sm text-slate-500">这个面板不在你的权限范围内</p>
        <p className="text-xs text-slate-400">需要查看请联系主管调整账号角色</p>
      </div>
    </div>
  );
}
