import Link from 'next/link';
import { getWorkspaceStats } from '@/lib/workspace/stats';
import { can, type Role } from '@/lib/auth/roles';

/**
 * 首页顶部概览：这一批到哪了 + 下一步该做什么。
 *
 * 对应老师方法论的「一屏看清五件事」的轻量版：缺什么、缺多少、下一步怎么办，
 * 数字与左栏角标、待确认区同一口径（都走 getWorkspaceStats）。
 */
export default async function WorkspaceOverview({ role }: { role: Role }) {
  const s = await getWorkspaceStats();
  const pct = (n: number) => (s.total > 0 ? Math.round((n / s.total) * 100) : 0);

  const next: { href: string; text: string }[] = [];
  if ((can(role, 'reviewFields') || can(role, 'editCard')) && s.pending > 0) {
    next.push({ href: '/confirm', text: `先清待确认 ${s.pending} 处` });
  }
  if (s.todo > 0) next.push({ href: '/?dstatus=todo', text: `${s.todo} 张待识别` });
  if (s.review > 0) next.push({ href: '/?dstatus=review', text: `${s.review} 张待核对/出卡` });

  return (
    <section className="rounded-xl border border-line bg-white p-4">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="min-w-[200px]">
          <div className="flex items-baseline gap-1.5">
            <span className="text-2xl font-semibold tabular-nums">{s.total}</span>
            <span className="text-xs text-slate-400">张图纸 · 法兰盘</span>
          </div>
          <div className="mt-1.5 flex h-1.5 w-full max-w-[220px] overflow-hidden rounded-full bg-slate-100">
            <span style={{ width: `${pct(s.done)}%` }} className="bg-emerald-500" />
            <span style={{ width: `${pct(s.review)}%` }} className="bg-amber-400" />
            <span style={{ width: `${pct(s.todo)}%` }} className="bg-sky-400" />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
          <span className="flex items-center gap-1.5">
            <i className="size-1.5 rounded-full bg-emerald-500" />
            已完成 {s.done} <span className="text-slate-400">· {pct(s.done)}%</span>
          </span>
          <span className="flex items-center gap-1.5">
            <i className="size-1.5 rounded-full bg-amber-400" />
            待核对 {s.review} <span className="text-slate-400">· {pct(s.review)}%</span>
          </span>
          <span className="flex items-center gap-1.5">
            <i className="size-1.5 rounded-full bg-sky-400" />
            待识别 {s.todo} <span className="text-slate-400">· {pct(s.todo)}%</span>
          </span>
        </div>

        {next.length > 0 && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-slate-400">下一步</span>
            {next.slice(0, 2).map((n) => (
              <Link
                key={n.href}
                href={n.href}
                className="rounded-lg border border-brand/20 bg-brand-soft px-2.5 py-1 text-[12px] font-medium text-brand hover:bg-brand/10"
              >
                {n.text} →
              </Link>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
