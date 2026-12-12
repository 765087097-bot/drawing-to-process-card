import Link from 'next/link';
import { getWorkspaceStats } from '@/lib/workspace/stats';

/**
 * 台面顶部的状态条：
 *
 * 第一行是这一批的进度（数字与左栏角标同源，都走 getWorkspaceStats），
 * 第二行是老师方法论要求先说清的四件事：缺什么 / 缺多少 / 为什么停 / 怎么补。
 * 只放能追到库里的数，追不到就写口径，不编比例。
 */
export default async function PipelineRibbon() {
  const s = await getWorkspaceStats();
  const pct = (n: number) => (s.total > 0 ? Math.round((n / s.total) * 100) : 0);

  const steps: { label: string; value: number; href: string; tone: string }[] = [
    { label: '收图', value: s.total, href: '#upload', tone: 'text-slate-700' },
    { label: '待识别', value: s.todo, href: '#drawings', tone: s.todo > 0 ? 'text-sky-700' : 'text-slate-400' },
    { label: '待核对', value: s.review, href: '#drawings', tone: s.review > 0 ? 'text-amber-700' : 'text-slate-400' },
    { label: '已出卡', value: s.done, href: '#drawings', tone: 'text-violet-700' },
    { label: '已锁定', value: s.done, href: '#drawings', tone: 'text-emerald-700' },
  ];

  const todo = s.pending > 0 ? '去 02 待确认逐条拍板' : '直接出卡 → 签审';

  return (
    <section id="top" className="rounded-xl border border-line bg-white px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-3">
          <Ring pct={pct(s.done)} />
          <div>
            <div className="flex items-baseline gap-1.5">
              <span className="text-[24px] font-semibold leading-none tabular-nums">{s.total}</span>
              <span className="text-[11px] text-slate-400">张图纸 · 法兰盘</span>
            </div>
            <p className="mt-1 text-[10.5px] text-slate-400">
              已完成 {s.done} · 待拍板 {s.pending}
            </p>
          </div>
        </div>

        <div className="flex h-1.5 w-[150px] overflow-hidden rounded-full bg-slate-100">
          <span style={{ width: `${pct(s.done)}%` }} className="bg-emerald-500" />
          <span style={{ width: `${pct(s.review)}%` }} className="bg-amber-400" />
          <span style={{ width: `${pct(s.todo)}%` }} className="bg-sky-400" />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {steps.map((st) => (
            <Link
              key={st.label}
              href={st.href}
              className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[11px] text-slate-500 ring-1 ring-line transition hover:ring-brand/30"
            >
              {st.label}
              <span className={`font-semibold tabular-nums ${st.tone}`}>{st.value}</span>
            </Link>
          ))}
        </div>
      </div>

      <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-dashed border-line pt-2 text-[11px] text-slate-400">
        <span>
          缺什么 <b className="font-medium text-slate-600">{s.pending > 0 ? `${s.pending} 处待人拍板` : '没有待拍板项'}</b>
        </span>
        <span className="text-slate-200">·</span>
        <span>
          缺多少{' '}
          <b className="font-medium text-slate-600">
            工序 {s.pendingSteps} 道 / 字段 {s.pendingFields} 个
          </b>
        </span>
        <span className="text-slate-200">·</span>
        <span>
          为什么停 <b className="font-medium text-slate-600">规则拦下的必须人确认</b>
        </span>
        <span className="text-slate-200">·</span>
        <span>
          怎么补 <b className="font-medium text-slate-600">{todo}</b>
        </span>
      </p>
    </section>
  );
}

/** 批次完成度环：第一屏给一个一眼能看懂的主视觉，而不是一排等重的数字 */
function Ring({ pct }: { pct: number }) {
  const r = 17;
  const c = 2 * Math.PI * r;
  const dash = (c * Math.max(0, Math.min(100, pct))) / 100;
  return (
    <svg width="44" height="44" viewBox="0 0 44 44" className="shrink-0" aria-hidden>
      <circle cx="22" cy="22" r={r} fill="none" stroke="#e8edf5" strokeWidth="4" />
      <circle
        cx="22"
        cy="22"
        r={r}
        fill="none"
        stroke="#059669"
        strokeWidth="4"
        strokeLinecap="round"
        strokeDasharray={`${dash} ${c}`}
        transform="rotate(-90 22 22)"
      />
      <text x="22" y="26" textAnchor="middle" fontSize="10.5" fontWeight="600" fill="#0f172a">
        {pct}%
      </text>
    </svg>
  );
}