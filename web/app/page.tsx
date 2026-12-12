import { Suspense } from 'react';
import WorkbenchShell from '@/components/workspace/WorkbenchShell';
import PipelineRibbon from '@/components/workspace/PipelineRibbon';
import CompactChat from '@/components/workspace/CompactChat';
import UploadSection from '@/components/sections/UploadSection';
import ConfirmSection from '@/components/sections/ConfirmSection';
import DrawingsSection from '@/components/sections/DrawingsSection';
import DeskSection from '@/components/sections/DeskSection';
import MetricsSection from '@/components/sections/MetricsSection';
import LedgerSection from '@/components/sections/LedgerSection';
import { currentRole } from '@/lib/env';
import { can, ROLE_LABEL } from '@/lib/auth/roles';
import { listModels } from '@/lib/ai/models';
import { SKILLS } from '@/lib/ai/skills';
import { workbenchRail, visiblePanels, type PanelId } from '@/lib/workspace/nav';
import { getWorkspaceStats } from '@/lib/workspace/stats';

export const dynamic = 'force-dynamic';

/**
 * 一张台面（桌面三栏）：
 *   左栏目录 / 中间上传+进展+图纸清单 / 右侧切换面板 + 右下角 AI 问答。
 * 全部在同一屏内完成，不整页滚动；右侧面板是 useState 切换，中间是 scrollTo。
 */
export default async function WorkbenchPage({
  searchParams,
}: {
  searchParams?: { dstatus?: string; dq?: string; dpage?: string; cpage?: string };
}) {
  const role = currentRole();
  const stats = await getWorkspaceStats();
  const groups = workbenchRail(role, stats.pending);
  const panels = visiblePanels(role);
  const defaultPanel: PanelId = panels[0] ?? 'desk';

  const models = listModels().map(({ resolveModel, ...rest }) => rest);
  const defaultModel = models.find((m) => m.configured)?.id ?? models[0]?.id ?? 'deepseek-chat';
  const examples = SKILLS.find((s) => s.id === 'general')?.examples ?? [];

  const panelContent: Partial<Record<PanelId, React.ReactNode>> = {};
  if (panels.includes('confirm')) {
    panelContent.confirm = <ConfirmSection params={{ cpage: searchParams?.cpage }} />;
  }
  if (panels.includes('desk')) panelContent.desk = <DeskSection />;
  if (panels.includes('metrics')) panelContent.metrics = <MetricsSection />;
  if (panels.includes('corrections')) panelContent.corrections = <LedgerSection />;

  const footer = (
    <div className="rounded-lg border border-dashed border-line bg-slate-50/60 p-2.5 text-[10.5px] leading-relaxed text-slate-500">
      <p className="font-medium text-slate-600">口径边界</p>
      <ul className="mt-1 space-y-0.5">
        <li>· AI 只出草稿，签审只认登录人；</li>
        <li>· 图上读不到的值留空标「待核」，不猜；</li>
        <li>· 工时按《口径 v2》，宽放只乘五类车削。</li>
      </ul>
    </div>
  );

  const center = (
    <div className="space-y-3">
      <Suspense fallback={<div className="h-24 animate-pulse rounded-xl border border-line bg-slate-50/70" aria-hidden />}>
        <PipelineRibbon />
      </Suspense>

      {can(role, 'upload') && (
        <section id="upload" className="scroll-mt-2">
          <BlockHead num="01" label="上传图纸" note="客户图纸入库：上传、去重、排队识别" />
          <Suspense fallback={<Skeleton h="h-44" />}>
            <UploadSection />
          </Suspense>
        </section>
      )}

      <section id="drawings" className="scroll-mt-2">
        <BlockHead num="03" label="图纸清单" note="状态、搜索、每张的下一步" />
        <Suspense fallback={<Skeleton h="h-96" />}>
          <DrawingsSection params={searchParams} />
        </Suspense>
      </section>
    </div>
  );

  return (
    <WorkbenchShell
      groups={groups}
      footer={footer}
      buildId={(process.env.NEXT_PUBLIC_BUILD_ID ?? 'dev').toString().slice(0, 12)}
      center={center}
      panels={panelContent}
      chat={
        <CompactChat
          roleLabel={ROLE_LABEL[role]}
          models={models}
          defaultModel={defaultModel}
          examples={examples}
        />
      }
      defaultPanel={defaultPanel}
    />
  );
}

function BlockHead({ num, label, note }: { num: string; label: string; note?: string }) {
  return (
    <div className="mb-2 flex items-center gap-2">
      <span className="grid h-[17px] min-w-[17px] place-items-center rounded-[5px] bg-white px-1 text-[10px] font-semibold tabular-nums text-slate-400 ring-1 ring-line">
        {num}
      </span>
      <span className="shrink-0 text-[12px] font-medium tracking-wide text-slate-600">{label}</span>
      {note && <span className="hidden truncate text-[11px] text-slate-400 lg:inline">· {note}</span>}
      <span className="h-px flex-1 bg-line/70" />
    </div>
  );
}

function Skeleton({ h }: { h: string }) {
  return <div className={`${h} animate-pulse rounded-xl border border-dashed border-line bg-slate-50/70`} aria-hidden />;
}
