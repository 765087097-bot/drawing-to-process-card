import { Suspense, type ReactNode } from 'react';
import WorkbenchShell from '@/components/workspace/WorkbenchShell';
import WorkspaceAside from '@/components/workspace/WorkspaceAside';
import DrawingsSection from '@/components/sections/DrawingsSection';
import ConfirmSection from '@/components/sections/ConfirmSection';
import UploadSection from '@/components/sections/UploadSection';
import MetricsSection from '@/components/sections/MetricsSection';
import LedgerSection from '@/components/sections/LedgerSection';
import DeskSection from '@/components/sections/DeskSection';
import ChatSection from '@/components/sections/ChatSection';
import { currentRole } from '@/lib/env';
import { workspaceSections, hasSection } from '@/lib/workspace/sections';
import { getWorkspaceStats } from '@/lib/workspace/stats';

export const dynamic = 'force-dynamic';

/**
 * 单页工作台（三栏）。
 *
 * 左：编号分区 01–07；中：当前那一步；右：本轮批次 + 下一步 + 口径边界。
 * 所有模块都在这一页里，切换只改 hash、不刷新，已填表单和对话不丢。
 * 旧地址（/confirm、/chat…）仍可用，只是不再有左侧分区栏。
 */
export default async function OnePageWorkbench({
  searchParams,
}: {
  searchParams?: {
    dstatus?: string;
    dq?: string;
    dpage?: string;
    cpage?: string;
    drawingId?: string;
    cardId?: string;
  };
}) {
  const role = currentRole();
  const sections = workspaceSections(role);
  const stats = await getWorkspaceStats();

  const items = sections.map((s) => ({
    id: s.id,
    label: s.label,
    desc: s.hint ?? '',
    badge: s.id === 'confirm' ? stats.pending : undefined,
  }));

  const fallback = <div className="card h-44 animate-pulse border-dashed bg-slate-50/70" aria-hidden />;
  const wrap = (node: ReactNode) => <Suspense fallback={fallback}>{node}</Suspense>;

  const panels = [
    { id: 'drawings', node: wrap(<DrawingsSection params={searchParams} />) },
    ...(hasSection(sections, 'confirm')
      ? [{ id: 'confirm', node: wrap(<ConfirmSection params={searchParams} />) }]
      : []),
    ...(hasSection(sections, 'upload') ? [{ id: 'upload', node: wrap(<UploadSection />) }] : []),
    ...(hasSection(sections, 'metrics') ? [{ id: 'metrics', node: wrap(<MetricsSection />) }] : []),
    ...(hasSection(sections, 'ledger') ? [{ id: 'ledger', node: wrap(<LedgerSection />) }] : []),
    { id: 'desk', node: wrap(<DeskSection />) },
    ...(hasSection(sections, 'chat')
      ? [{ id: 'chat', node: wrap(<ChatSection searchParams={searchParams} />) }]
      : []),
  ];

  return <WorkbenchShell items={items} panels={panels} aside={<WorkspaceAside role={role} />} />;
}
