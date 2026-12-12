'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';

type Step = { num: string; label: string; href: string; hint: string; match: (p: string, d: string | null) => boolean };

const STEPS: Step[] = [
  {
    num: '01',
    label: '收图与图纸',
    href: '/',
    hint: '图纸清单、状态与搜索，上传也从这里进',
    match: (p, d) => p === '/' && !d,
  },
  {
    num: '02',
    label: '待识别',
    href: '/?dstatus=todo',
    hint: '上传后还没解析出字段，点进去跑识别',
    match: (p, d) => p === '/' && d === 'todo',
  },
  {
    num: '03',
    label: '待核对',
    href: '/confirm',
    hint: 'AI 拿不准、需要人拍板的部分',
    match: (p) => p === '/confirm',
  },
  {
    num: '04',
    label: '待出卡',
    href: '/?dstatus=review',
    hint: '字段已核对，生成工序卡草稿',
    match: (p, d) => p === '/' && d === 'review',
  },
  {
    num: '05',
    label: '待签审',
    href: '/?dstatus=done',
    hint: '已出卡，走审核 → 批准 → 锁定',
    match: (p, d) => p === '/' && d === 'done',
  },
];

/**
 * 内容区顶部的步骤条：一张图纸从进来到锁定的五步。
 *
 * 和左栏主线同源，但这里是「横向进度条」——当前步高亮、前面完成、后面待办，
 * 一屏就能看清自己在工序卡的哪一段，也对应参考工作台的「步骤 N/5 + 上一/下一环节」。
 */
export default function StepBar() {
  const pathname = usePathname() ?? '/';
  const d = useSearchParams()?.get('dstatus') ?? null;

  const idx = STEPS.findIndex((s) => s.match(pathname, d));
  if (idx < 0) return null; // 治理工具页（指标/台账/规则/问答）不显示主线步骤条

  const current = STEPS[idx];
  const prev = STEPS[idx - 1];
  const next = STEPS[idx + 1];

  return (
    <div className="mb-4 rounded-xl border border-line bg-white px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="text-[11px] font-medium tabular-nums text-slate-400">
          步骤 {current.num} / 05
        </span>
        <span className="text-[13px] font-semibold text-ink">{current.label}</span>
        <span className="hidden text-[12px] text-slate-400 sm:inline">{current.hint}</span>

        <div className="ml-auto flex items-center gap-1.5">
          {prev && (
            <Link href={prev.href} className="btn btn-sm">
              ← {prev.label}
            </Link>
          )}
          {next && (
            <Link href={next.href} className="btn btn-sm">
              {next.label} →
            </Link>
          )}
        </div>
      </div>

      <ol className="mt-2.5 flex items-center gap-1">
        {STEPS.map((s, i) => {
          const on = i === idx;
          const done = i < idx;
          return (
            <li key={s.num} className="flex flex-1 items-center gap-1">
              <Link
                href={s.href}
                title={s.hint}
                className={`flex h-6 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full px-2 text-[11px] transition ${
                  on
                    ? 'bg-brand font-medium text-white'
                    : done
                      ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                      : 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                }`}
              >
                <span className="tabular-nums">{s.num}</span>
                <span className="hidden truncate lg:inline">{s.label}</span>
              </Link>
              {i < STEPS.length - 1 && (
                <span className={`h-px w-2 shrink-0 ${i < idx ? 'bg-emerald-300' : 'bg-slate-200'}`} aria-hidden />
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
