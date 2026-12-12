import { getWorkspaceStats } from '@/lib/workspace/stats';
import { can, type Role } from '@/lib/auth/roles';
import { uploadEnabled } from '@/lib/env';

/**
 * 工作台右栏：随时能看见「这一批进度到哪」「现在该我做什么」「哪些数字只是草稿」。
 *
 * 参照成熟工作台的做法把全局状态钉在右侧，主区只负责当前那一步；
 * 数字来自 getWorkspaceStats()，和左栏角标、图纸区统计同一口径。
 */
export default async function WorkspaceAside({ role }: { role: Role }) {
  const s = await getWorkspaceStats();
  const pct = (n: number) => (s.total > 0 ? Math.round((n / s.total) * 100) : 0);

  const canReview = can(role, 'reviewFields') || can(role, 'editCard');
  const canUpload = can(role, 'upload') && uploadEnabled();
  const canMetrics = can(role, 'viewMetrics');

  const steps: { href: string; title: string; desc: string; cta: string }[] = [];
  if (canReview && s.pending > 0) {
    steps.push({
      href: '#confirm',
      title: `先清待确认 ${s.pending} 处`,
      desc: '工序草稿与未核对字段都在这儿，拍板后才进下一步。',
      cta: '去待确认',
    });
  }
  if (s.todo > 0) {
    steps.push({
      href: '#drawings',
      title: `${s.todo} 张还没识别`,
      desc: '上传后未解析出字段，先跑识别再核对。',
      cta: '看图列表',
    });
  }
  if (s.review > 0) {
    steps.push({
      href: '#drawings',
      title: `${s.review} 张待核对`,
      desc: '字段或工序还没人工确认，确认后才出卡。',
      cta: '去核对',
    });
  }
  if (canUpload) {
    steps.push({
      href: '#upload',
      title: '收下新一批客户图纸',
      desc: 'PDF/图片直接拖进来，重复文件自动复用。',
      cta: '上传图纸',
    });
  }
  if (canMetrics) {
    steps.push({
      href: '#metrics',
      title: '看这一批的指标',
      desc: '字段准确率、修改率、耗时与成本都在指标区。',
      cta: '看指标',
    });
  }

  return (
    <>
      <div className="card p-3.5">
        <div className="flex items-baseline justify-between">
          <span className="text-[11px] font-medium uppercase tracking-[0.16em] text-slate-400">本轮批次</span>
          <span className="text-[11px] text-slate-400">法兰盘</span>
        </div>
        <div className="mt-2 flex items-baseline gap-1.5">
          <span className="text-2xl font-semibold tabular-nums">{s.total}</span>
          <span className="text-[12px] text-slate-400">张图纸</span>
        </div>

        {s.total > 0 ? (
          <>
            <div className="mt-2.5 flex h-2 overflow-hidden rounded-full bg-slate-100">
              <span style={{ width: `${pct(s.done)}%` }} className="bg-emerald-500" />
              <span style={{ width: `${pct(s.review)}%` }} className="bg-amber-400" />
              <span style={{ width: `${pct(s.todo)}%` }} className="bg-sky-400" />
            </div>
            <dl className="mt-2.5 space-y-1 text-[12px]">
              <div className="flex items-center justify-between">
                <dt className="flex items-center gap-1.5 text-slate-500">
                  <i className="size-1.5 rounded-full bg-emerald-500" />
                  已完成
                </dt>
                <dd className="tabular-nums text-slate-600">
                  {s.done} <span className="text-slate-400">· {pct(s.done)}%</span>
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="flex items-center gap-1.5 text-slate-500">
                  <i className="size-1.5 rounded-full bg-amber-400" />
                  待核对
                </dt>
                <dd className="tabular-nums text-slate-600">
                  {s.review} <span className="text-slate-400">· {pct(s.review)}%</span>
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="flex items-center gap-1.5 text-slate-500">
                  <i className="size-1.5 rounded-full bg-sky-400" />
                  待识别
                </dt>
                <dd className="tabular-nums text-slate-600">
                  {s.todo} <span className="text-slate-400">· {pct(s.todo)}%</span>
                </dd>
              </div>
            </dl>
          </>
        ) : (
          <p className="mt-2 text-[12px] text-slate-400">
            {s.error ? `暂时读不到数据：${s.error}` : '还没有图纸。'}
          </p>
        )}

        {canReview && (
          <div className="mt-3 flex items-center justify-between rounded-lg bg-slate-50 px-2.5 py-2">
            <span className="text-[12px] text-slate-500">待人拍板</span>
            <a href="#confirm" className="text-[12px] font-medium text-brand hover:underline">
              {s.pending} 处 →
            </a>
          </div>
        )}
      </div>

      {steps.length > 0 && (
        <div className="card p-3.5">
          <div className="text-[11px] font-medium uppercase tracking-[0.16em] text-slate-400">下一件该做的事</div>
          <ul className="mt-2 space-y-2.5">
            {steps.slice(0, 3).map((it) => (
              <li key={it.title} className="border-l-2 border-brand/30 pl-2.5">
                <a href={it.href} className="text-[13px] font-medium text-ink hover:text-brand">
                  {it.title}
                  <span className="ml-1 text-[11px] font-normal text-brand">{it.cta} →</span>
                </a>
                <p className="mt-0.5 text-[11px] leading-relaxed text-slate-400">{it.desc}</p>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="rounded-xl border border-dashed border-line bg-slate-50/60 p-3 text-[11px] leading-relaxed text-slate-500">
        <div className="font-medium text-slate-600">这些数字的边界</div>
        <ul className="mt-1 space-y-1">
          <li>· AI 输出的是草稿，签审结论只认登录人；</li>
          <li>· 图纸上读不到的值留空并标「待核」，不猜；</li>
          <li>· 工时按《工时定额计算口径 v2》，宽放只乘五类车削。</li>
        </ul>
      </div>
    </>
  );
}
