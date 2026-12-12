'use client';

import { useEffect, useRef, useState } from 'react';

interface ToolCall {
  name: string;
  args: Record<string, unknown>;
  evidence: string;
}

interface Msg {
  role: 'user' | 'assistant';
  text: string;
  evidence?: string[];
  limitations?: string[];
  toolCalls?: ToolCall[];
  traceId?: string;
  latencyMs?: number;
}

const SUGGESTIONS = [
  '现在各签审关积压多少张卡？',
  'FLG-001 这张图的字段抽到了什么？有没有低置信的？',
  '有哪些卡缺单件工时，不能提交？',
  'R05 这条规则是怎么规定的？',
];

export default function ChatClient({
  roleLabel,
  context,
}: {
  roleLabel: string;
  context?: { drawingId?: string; cardId?: string };
}) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [msgs, busy]);

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setError(null);
    setBusy(true);
    const next: Msg[] = [...msgs, { role: 'user', text: q }];
    setMsgs(next);
    setInput('');

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: next.map((m) => ({ role: m.role, content: m.text })),
          context,
        }),
      });
      const j = await res.json();
      if (!res.ok || !j.ok) {
        throw new Error(j.message ?? `请求失败（HTTP ${res.status}）`);
      }
      setMsgs((cur) => [
        ...cur,
        {
          role: 'assistant',
          text: j.answer,
          evidence: j.evidence ?? [],
          limitations: j.limitations ?? [],
          toolCalls: j.toolCalls ?? [],
          traceId: j.traceId,
          latencyMs: j.latencyMs,
        },
      ]);
    } catch (e) {
      setError((e as Error).message);
      // 把失败也留在对话里，避免"问了没反应"
      setMsgs((cur) => [
        ...cur,
        { role: 'assistant', text: `（这次没答上来）${(e as Error).message}`, limitations: ['本次调用失败，详见 ai_logs'] },
      ]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex h-[calc(100vh-190px)] max-w-4xl flex-col">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">问答</h1>
          <p className="mt-0.5 text-xs text-slate-500">
            只读助手 · 每条结论都带证据与限制 · 当前身份：{roleLabel}
          </p>
        </div>
        <span className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] text-amber-800">
          不会改动任何数据；要改卡请去核对页 / 工序卡页
        </span>
      </div>

      <div
        ref={listRef}
        className="flex-1 space-y-3 overflow-y-auto rounded-xl border border-line bg-white p-4"
      >
        {msgs.length === 0 && (
          <div className="space-y-3">
            <p className="text-sm text-slate-600">
              可以问库存事实，比如各关积压、某张图的字段、缺工时的卡、某条规则的口径。
              回答会分成「结论 / 证据 / 限制」三块——证据追不到时它会说没有，而不是猜。
            </p>
            <div className="flex flex-wrap gap-2">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => send(s)}
                  className="rounded-lg border border-line bg-slate-50 px-3 py-1.5 text-xs text-slate-700 transition hover:bg-slate-100"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {msgs.map((m, i) =>
          m.role === 'user' ? (
            <div key={i} className="flex justify-end">
              <div className="max-w-[85%] rounded-xl bg-brand px-3 py-2 text-sm text-white">{m.text}</div>
            </div>
          ) : (
            <div key={i} className="flex justify-start">
              <div className="max-w-[92%] space-y-2 rounded-xl border border-line bg-slate-50 px-3 py-2">
                <p className="whitespace-pre-wrap text-sm text-ink">{m.text}</p>

                {m.evidence && m.evidence.length > 0 && (
                  <details className="text-xs">
                    <summary className="cursor-pointer text-slate-500">证据（{m.evidence.length}）</summary>
                    <ul className="mt-1 space-y-0.5 pl-4 text-slate-600">
                      {m.evidence.map((e, k) => (
                        <li key={k} className="list-disc">
                          {e}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}

                {m.limitations && m.limitations.length > 0 && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
                    <span className="font-medium">限制：</span>
                    {m.limitations.join('；')}
                  </div>
                )}

                {m.toolCalls && m.toolCalls.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {m.toolCalls.map((t, k) => (
                      <span
                        key={k}
                        title={t.evidence}
                        className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-500"
                      >
                        {t.name}
                      </span>
                    ))}
                  </div>
                )}

                {m.traceId && (
                  <p className="font-mono text-[10px] text-slate-400">
                    trace {m.traceId.slice(0, 8)} · {(m.latencyMs ?? 0) / 1000}s
                  </p>
                )}
              </div>
            </div>
          )
        )}

        {busy && (
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-brand" />
            正在查数据并组织回答…
          </div>
        )}
      </div>

      {error && <p className="mt-2 text-xs text-rose-700">{error}</p>}

      <div className="mt-3 rounded-xl border border-line bg-white p-2">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send(input);
            }
          }}
          rows={2}
          placeholder="问点什么…（Enter 发送，Shift+Enter 换行）"
          className="w-full resize-none rounded-lg border-0 px-2 py-1 text-sm outline-none focus:ring-0"
        />
        <div className="flex items-center justify-between px-1">
          <span className="text-[11px] text-slate-400">
            回答由模型 + 只读工具生成；每次调用都写 ai_logs
          </span>
          <button
            type="button"
            onClick={() => send(input)}
            disabled={busy || input.trim() === ''}
            className="rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
          >
            {busy ? '处理中…' : '发送'}
          </button>
        </div>
      </div>
    </div>
  );
}
