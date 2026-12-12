import { Suspense } from 'react';
import DrawingsSection from '@/components/sections/DrawingsSection';
import WorkspaceOverview from '@/components/workspace/WorkspaceOverview';
import { currentRole } from '@/lib/env';

export const dynamic = 'force-dynamic';

/**
 * 首页 = 主线第一步「收图与图纸」。
 *
 * 上一版把七个分区全塞进一页、用 hash 切换，导致 hydration 报错、滚一屏就迷路；
 * 现在改回真实路由：每个分区一个地址，左栏统一导航（见 layout 与 WorkbenchNav），
 * 首页只负责「这一批到哪了 + 图纸清单」。
 */
export default async function HomePage() {
  const role = currentRole();

  return (
    <div className="space-y-4">
      <Suspense
        fallback={<div className="h-16 animate-pulse rounded-xl border border-dashed bg-slate-50/70" aria-hidden />}
      >
        <WorkspaceOverview role={role} />
      </Suspense>
      <Suspense fallback={<div className="card h-44 animate-pulse border-dashed bg-slate-50/70" aria-hidden />}>
        <DrawingsSection />
      </Suspense>
    </div>
  );
}
