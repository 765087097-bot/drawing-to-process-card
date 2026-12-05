'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

/**
 * 工艺员指令框：一句话让工艺员把卡整理到「待提交」。
 * 只调服务端的 /api/assistant/engineer，权限、留痕、签审身份都在服务端判定。
 */

type CardResult = {
  drawingNo: string;
  cardNo?: string;
  status?: string;
  stepsConfirmed?: number;
  timesFilled?: number;
  rulesAcked?: number;
  rulesPending?: string[];
  noTimeSample?: string[];
  submitted?: boolean;
  error?: string;
  submitError?: string;
  rulesError?: string;
};

export default function AssistantBar() {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [cards, setCards] = useState<CardResult[] | null>(null);
  const router = useRouter();

  async function run() {
    if (!text.trim() || busy) return;
    setBusy(true);
    setMsg(null);
    setCards(null);
    try {
      const res = await fetch('/api/assistant/engineer', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setMsg(data.message || `执行失败（${res.status}）`);
        return;
      }
      setCards(data.cards as CardResult[]);
      const okCount = (data.cards as CardResult[]).filter((c) => !c.error).length;
      setMsg(`已处理 ${okCount}/${(data.cards as CardResult[]).length} 张卡`);
      router.refresh();
    } catch {
      setMsg('执行失败：网络或服务异常');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] uppercase tracking-wider text-slate-400">跟工艺员说</span>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') run();
          }}
          placeholder="把 FLG-028 跑到待提交：工时按历史中位数补，规则理由按图号写"
          className="min-w-0 flex-1 rounded border border-slate-200 px-2.5 py-1.5 text-sm outline-none focus:border-slate-400"
        />
        <button onClick={run} disabled={busy} className="btn btn-primary disabled:opacity-50">
          {busy ? '执行中…' : '执行'}
        </button>
      </div>

      <p className="mt-1.5 text-[12px] text-muted">
        支持：单卡 / <span className="font-mono">FLG-030 到 FLG-021</span> 批量；说「只确认」则不改工时与规则；说「提交」才走提交审核。
        签审人始终是你登录的账号，指令里写谁都不算数。
      </p>

      {msg && <div className="mt-2 rounded bg-slate-50 px-3 py-2 text-[13px] text-slate-700">{msg}</div>}

      {cards && cards.length > 0 && (
        <ul className="mt-2 divide-y divide-slate-100 text-[13px]">
          {cards.map((c) => (
            <li key={c.drawingNo} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-1.5">
              <span className="font-mono text-slate-900">{c.drawingNo}</span>
              {c.cardNo && <span className="text-slate-500">{c.cardNo}</span>}
              {c.error ? (
                <span className="text-rose-600">{c.error}</span>
              ) : (
                <>
                  <span className="text-slate-600">
                    工序确认 {c.stepsConfirmed ?? 0} · 补工时 {c.timesFilled ?? 0} · 规则确认 {c.rulesAcked ?? 0}
                  </span>
                  {c.status && <span className="text-slate-500">状态 {c.status}</span>}
                  {c.submitted && <span className="text-emerald-700">已提交审核</span>}
                  {c.submitError && <span className="text-rose-600">提交被拦：{c.submitError}</span>}
                  {c.noTimeSample && c.noTimeSample.length > 0 && (
                    <span className="text-amber-700">缺历史样本：{c.noTimeSample.join('、')}</span>
                  )}
                  {c.rulesPending && c.rulesPending.length > 0 && (
                    <span className="text-amber-700">规则待确认：{c.rulesPending.join('、')}</span>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
