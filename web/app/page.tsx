import { Suspense } from 'react';
import SectionShell from '@/components/workspace/SectionShell';
import DrawingsSection from '@/components/sections/DrawingsSection';
import ConfirmSection from '@/components/sections/ConfirmSection';
import UploadSection from '@/components/sections/UploadSection';
import MetricsSection from '@/components/sections/MetricsSection';
import LedgerSection from '@/components/sections/LedgerSection';
import DeskSection from '@/components/sections/DeskSection';
import ChatSection from '@/components/sections/ChatSection';
import { currentRole } from '@/lib/env';
import { workspaceSections, hasSection } from '@/lib/workspace/sections';

export const dynamic = 'force-dynamic';

/**
 * 单页工作台。
 *
 * 以前是 7 个互相跳转的页面（工作台 / 待确认 / 总控台 / 上传 / 指标 / 台账 / 问答），
 * 现在合成一页、按「先看后做」的顺序排：
 *   图纸 → 待确认 → 上传 → 指标 → 台账 → 总控台 → 问答
 *
 * 每块用 Suspense 各自流式出：图纸先出来，指标和台账慢慢补，
 * 不会因为一块查询慢就整页白屏。分区按角色裁剪，看不到的入口也不会渲染，
 * 免得里面的 redirect() 把整页带走。
 */
function Fallback({ height = 'h-28' }: { height?: string }) {
  return <div className={`card animate-pulse border-dashed bg-slate-50/70 ${height}`} aria-hidden />;
}

export default function OnePageWorkbench({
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
  const showConfirm = hasSection(sections, 'confirm');
  const showUpload = hasSection(sections, 'upload');
  const showMetrics = hasSection(sections, 'metrics');
  const showLedger = hasSection(sections, 'ledger');
  const showChat = hasSection(sections, 'chat');

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-[11px] font-medium uppercase tracking-[0.18em] text-slate-400">
            单页工作台 · ONE PAGE
          </div>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">图纸 → 工序卡</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            一张页面走完整个链路：看图纸 → 收 AI 拿不准的 → 上传新图 → 看指标 → 对台账 → 查规则 → 问 AI。
            AI 自动跑到待确认，人工拍板后才生效。
          </p>
        </div>
      </div>

      <SectionShell id="drawings" first>
        <Suspense fallback={<Fallback height="h-64" />}>
          <DrawingsSection params={searchParams} />
        </Suspense>
      </SectionShell>

      {showConfirm && (
        <SectionShell id="confirm">
          <Suspense fallback={<Fallback height="h-64" />}>
            <ConfirmSection params={searchParams} />
          </Suspense>
        </SectionShell>
      )}

      {showUpload && (
        <SectionShell id="upload">
          <Suspense fallback={<Fallback />}>
            <UploadSection />
          </Suspense>
        </SectionShell>
      )}

      {showMetrics && (
        <SectionShell id="metrics">
          <Suspense fallback={<Fallback height="h-72" />}>
            <MetricsSection />
          </Suspense>
        </SectionShell>
      )}

      {showLedger && (
        <SectionShell id="ledger">
          <Suspense fallback={<Fallback height="h-72" />}>
            <LedgerSection />
          </Suspense>
        </SectionShell>
      )}

      <SectionShell id="desk">
        <Suspense fallback={<Fallback height="h-72" />}>
          <DeskSection />
        </Suspense>
      </SectionShell>

      {showChat && (
        <SectionShell id="chat">
          <Suspense fallback={<Fallback height="h-72" />}>
            <ChatSection searchParams={searchParams} />
          </Suspense>
        </SectionShell>
      )}
    </div>
  );
}
