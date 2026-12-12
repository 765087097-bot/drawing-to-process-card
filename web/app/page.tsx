import { Suspense } from 'react';
import CanvasBlock from '@/components/workspace/CanvasBlock';
import PipelineRibbon from '@/components/workspace/PipelineRibbon';
import UploadSection from '@/components/sections/UploadSection';
import ConfirmSection from '@/components/sections/ConfirmSection';
import DrawingsSection from '@/components/sections/DrawingsSection';
import DeskSection from '@/components/sections/DeskSection';
import MetricsSection from '@/components/sections/MetricsSection';
import LedgerSection from '@/components/sections/LedgerSection';
import ChatSection from '@/components/sections/ChatSection';
import { currentRole } from '@/lib/env';
import { canSeeModule } from '@/lib/workspace/nav';

export const dynamic = 'force-dynamic';

/**
 * 唯一一张台面：七个模块在同一条画布上，按活干下来的顺序排。
 *
 * 为什么是「一条画布 + 左栏锚点」而不是分页面：
 * 分页面时点左栏＝换路由，任何一次路由失败都表现成「点了没反应」；
 * 这里左栏是纯锚点，模块全在同一个文档里，点了必然落到位。
 *
 * 每个模块单独一层 Suspense：谁先查到数据谁先显示，不让最慢的那块拖住第一屏。
 */
export default async function WorkbenchPage({
  searchParams,
}: {
  searchParams?: { dstatus?: string; dq?: string; dpage?: string; cpage?: string };
}) {
  const role = currentRole();
  const show = (id: string) => canSeeModule(id, role);

  return (
    <div className="space-y-1">
      <Suspense fallback={<div className="h-24 animate-pulse rounded-xl border border-line bg-slate-50/70" aria-hidden />}>
        <PipelineRibbon />
      </Suspense>

      {show('upload') && (
        <CanvasBlock id="upload" num="01" label="上传图纸" note="客户图纸入库：格式、去重、排队识别">
          <Suspense fallback={<Skeleton h="h-64" />}>
            <UploadSection />
          </Suspense>
        </CanvasBlock>
      )}

      {show('confirm') && (
        <CanvasBlock id="confirm" num="02" label="待确认" note="AI 拿不准、规则要求人拍板的部分">
          <Suspense fallback={<Skeleton h="h-52" />}>
            <ConfirmSection params={{ cpage: searchParams?.cpage }} />
          </Suspense>
        </CanvasBlock>
      )}

      <CanvasBlock id="drawings" num="03" label="图纸清单" note="状态、搜索、每张的下一步">
        <Suspense fallback={<Skeleton h="h-96" />}>
          <DrawingsSection params={searchParams} />
        </Suspense>
      </CanvasBlock>

      <CanvasBlock id="desk" num="04" label="总控台" note="规则、参数、错例经验与运行日志">
        <Suspense fallback={<Skeleton h="h-72" />}>
          <DeskSection />
        </Suspense>
      </CanvasBlock>

      {show('metrics') && (
        <CanvasBlock id="metrics" num="05" label="指标看板" note="准确率、修改率、耗时与成本，分母都写着">
          <Suspense fallback={<Skeleton h="h-80" />}>
            <MetricsSection />
          </Suspense>
        </CanvasBlock>
      )}

      {show('corrections') && (
        <CanvasBlock id="corrections" num="06" label="修正台账" note="人工改过什么、越用是否越准">
          <Suspense fallback={<Skeleton h="h-80" />}>
            <LedgerSection />
          </Suspense>
        </CanvasBlock>
      )}

      {show('chat') && (
        <CanvasBlock id="chat" num="07" label="问答" note="只读问答：积压、字段、工时、规则">
          <Suspense fallback={<Skeleton h="h-96" />}>
            <ChatSection />
          </Suspense>
        </CanvasBlock>
      )}
    </div>
  );
}

function Skeleton({ h }: { h: string }) {
  return <div className={`${h} animate-pulse rounded-xl border border-dashed border-line bg-slate-50/70`} aria-hidden />;
}
