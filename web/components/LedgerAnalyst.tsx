'use client';

import { useState } from 'react';

/**
 * 台账分析面板：一次提问 → 服务端跑只读 harness（最多 4 轮工具）→ 给出结论 + 证据 + 建议。
 * 界面上把“它查了哪几个工具”摊开显示，避免读到一个结论却不知道它看了什么。
 */

type Step = { round: number; tool: string; args: Record<string, unknown>; ok: boolean; rows: number };

type Answer = {
  summary?: string;
  evidence?: { claim: string; basis: string }[];
  suggestions?: { target: string; change: string; reason: string }[];
  limits?: string[];
};

export default function LedgerAnalyst() {
  const [q, setQ] = useState('这份台账现在最该改什么？依据是什么？');
  const [busy, setBusy] = useState(false);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function run() {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    setSteps(null);
    setAnswer(null);
    try {
      const res = await fetch('/api/corrections/analyze', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: q }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMsg(data.message || `失败（${res.status}）`);
        return;
      }
      setSteps(data.steps ?? []);
      setAnswer(data.answer ?? null);
      if (!data.ok) setMsg(data.message || '没有收口');
    } catch {
      setMsg('请求失败：网络或服务异常');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold">问台账（DeepSeek 只读分析）</h2>
        <p className="mt-0.5 text-xs text-slate-500">
          它只能读脱敏数据（图号哈希、字段值只给变化方向），不能改库；最多 4 轮工具调用，每次调用都写进 ai_logs。
        </p>
      </div>

      <div className="rounded-lg border border-line bg-white p-3">
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') run();
            }}
            placeholder="例：dimension 这类字段被改的方向是什么？要不要改抽取提示？"
            className="min-w-0 flex-1 rounded border border-slate-200 px-2.5 py-1.5 text-sm outline-none focus:border-slate-400"
          />
          <button onClick={run} disabled={busy} className="btn btn-primary disabled:opacity-50">
            {busy ? '分析中…' : '分析'}
          </button>
        </div>

        {msg && <div className="mt-2 rounded bg-rose-50 px-3 py-2 text-[13px] text-rose-700">{msg}</div>}

        {steps && steps.length > 0 && (
          <div className="mt-3 rounded bg-slate-50 px-3 py-2">
            <p className="text-[11px] uppercase tracking-wider text-slate-400">它查了什么</p>
            <ul className="mt-1 space-y-0.5 text-[12px] text-slate-600">
              {steps.map((s, i) => (
                <li key={`${s.round}-${i}`} className="font-mono">
                  第 {s.round} 轮 · {s.tool}({JSON.stringify(s.args)}) → {s.ok ? `${s.rows} 行` : '不可用'}
                </li>
              ))}
            </ul>
          </div>
        )}

        {answer && (
          <div className="mt-3 space-y-3 text-sm">
            {answer.summary && <p className="font-medium text-slate-800">{answer.summary}</p>}

            {answer.evidence && answer.evidence.length > 0 && (
              <div>
                <p className="text-[11px] uppercase tracking-wider text-slate-400">证据</p>
                <ul className="mt-1 space-y-1">
                  {answer.evidence.map((e, i) => (
                    <li key={i} className="text-[13px] text-slate-700">
                      <span>{e.claim}</span>
                      <span className="ml-1 font-mono text-[11px] text-slate-500">〔{e.basis}〕</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {answer.suggestions && answer.suggestions.length > 0 && (
              <div>
                <p className="text-[11px] uppercase tracking-wider text-slate-400">建议（人决定要不要改）</p>
                <ul className="mt-1 space-y-1.5">
                  {answer.suggestions.map((s, i) => (
                    <li key={i} className="rounded border border-line px-2.5 py-1.5 text-[13px]">
                      <span className="font-medium text-slate-800">{s.target}</span>
                      <span className="text-slate-600">：{s.change}</span>
                      <span className="mt-0.5 block text-[11px] text-slate-500">依据：{s.reason}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {answer.limits && answer.limits.length > 0 && (
              <div className="rounded bg-amber-50 px-3 py-2 text-[12px] text-amber-900">
                <span className="font-medium">这次算不出来的：</span> {answer.limits.join('；')}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
