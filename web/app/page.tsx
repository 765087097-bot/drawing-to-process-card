import { Suspense } from 'react';
import DrawingsSection from '@/components/sections/DrawingsSection';
import WorkspaceOverview from '@/components/workspace/WorkspaceOverview';
import { currentRole } from '@/lib/env';

export const dynamic = 'force-dynamic';

/**
 * 首页 = 主线第一步「收图与图纸」。
 *
 * 左栏（layout 里的 WorkbenchNav）常驻，点击只切右侧内容区、不整页刷新，
 * 所以这里必须把 searchParams 透传给图纸列表：否则「待识别 / 待出卡 / 待签审」
 * 这种 /?dstatus=… 的入口点了 URL 变、列表却不跟着过滤，看着就像“跳不出来”。
 */
export default async function HomePage({
  searchParams,
}: {
  searchParams?: { dstatus?: string; dq?: string; dpage?: string };
}) {
  const role = currentRole();

  return (
    <div className="space-y-4">
      <Suspense
        fallback={<div className="h-16 animate-pulse rounded-xl border border-dashed bg-slate-50/70" aria-hidden />}
      >
        <WorkspaceOverview role={role} />
      </Suspense>
      <Suspense fallback={<div className="card h-44 animate-pulse border-dashed bg-slate-50/70" aria-hidden />}>
        <DrawingsSection params={searchParams} />
      </Suspense>
    </div>
  );
}
