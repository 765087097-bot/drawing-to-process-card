import Link from 'next/link';
import { getWorkspaceStats } from '@/lib/workspace/stats';

/**
 * 台面顶部的「一屏看清」条：
 *
 * 左边是主线五步的进度（数字与左栏角标同源，都走 getWorkspaceStats），
 * 右边是老师方法论要求先说清的几件事：缺什么、缺多少、为什么停、怎么补。
 * 这里只放能追到库里的数，追不到就写口径，不编比例。
 */
export default async function PipelineRibbon() {
  const s = await getWorkspaceStats();
  const pct = (n: number) => (s.total > 0 ? Math.round((n / s.total) * 100) : 0);

  const steps: { num: string; label: string; value: string; href: string; tone: string }[] = [
    { num: '01', label: '收图', value: String(s.total), href: '#upload', tone: 'text-slate-700' },
    { num: '02', label: '待识别', value: String(s.todo), href: '#drawings', tone: s.todo > 0 ? 'text-sky-600' : 'text-slate-400' },
    { num: '03', label: '待核对', value: String(s.review), href: '#drawings', tone: s.review > 0 ? 'text-amber-600' : 'text-slate-400' },
    { num: '04', label: '已出卡', value: String(s.done), href: '#drawings', tone: 'text-violet-600' },
    { num: '05', label: '已锁定', value: String(s.done), href: '#drawings', tone: 'text-emerald-600' },
  ];

  return (
    <section id="top" className="rounded-xl border border-line bg-white">
      <div className="flex flex-wrap items-center gap-x-1 gap-y-2 px-4 py-3">
        <div className="mr-3 leading-tight">
          <div className="flex items-baseline gap-1.5">
            <span className="text-2xl font-semibold tabular-nums">{s.total}</span>
            <span className="text-xs text-slate-400">张图纸 · 法兰盘</span>
          </div>
          <div className="mt-1 flex h-1.5 w-[150px] overflow-hidden rounded-full bg-slate-100">
            <span style={{ width: `${pct(s.done)}%` }} className="bg-emerald-500" />
            <span style={{ width: `${pct(s.review)}%` }} className="bg-amber-400" />
            <span style={{ width: `${pct(s.todo)}%` }} className="bg-sky-400" />
          </div>
        </div>

        <ol className="flex flex-1 flex-wrap items-center gap-1">
          {steps.map((st, i) => (
            <li key={st.num} className="flex items-center gap-1">
              <Link
                href={st.href}
                className="flex items-baseline gap-1.5 rounded-lg px-2 py-1 transition hover:bg-slate-50"
              >
                <span className="text-[10px] tabular-nums text-slate-300">{st.num}</span>
                <span className="text-[12px] text-slate-500">{st.label}</span>
                <span className={`text-[15px] font-semibold tabular-nums ${st.tone}`}>{st.value}</span>
              </Link>
              {i < steps.length - 1 && <span className="text-[11px] text-slate-300">→</span>}
            </li>
          ))}
        </ol>
      </div>

      <div className="grid gap-px border-t border-line bg-line text-[11.5px] sm:grid-cols-4">
        <Cell k="缺什么" v={s.pending > 0 ? `${s.pending} 处待人拍板` : '没有待拍板项'} />
        <Cell k="缺多少" v={`工序 ${s.pendingSteps} 道 · 字段 ${s.pendingFields} 个`} />
        <Cell k="为什么停" v="AI 只出草稿，规则拦下的必须人确认" />
        <Cell k="怎么补" v={s.pending > 0 ? '去 02 待确认逐条拍板' : '直接出卡 → 签审'} href={s.pending > 0 ? '#confirm' : '#drawings'} />
      </div>
    </section>
  );
}

function Cell({ k, v, href }: { k: string; v: string; href?: string }) {
  const body = (
    <>
      <span className="mr-1.5 text-slate-400">{k}</span>
      <span className="text-slate-700">{v}</span>
      {href && <span className="ml-1 text-brand">→</span>}
    </>
  );
  return href ? (
    <Link href={href} className="bg-white px-4 py-2 transition hover:bg-brand-soft/50">
      {body}
    </Link>
  ) : (
    <div className="bg-white px-4 py-2">{body}</div>
  );
}
