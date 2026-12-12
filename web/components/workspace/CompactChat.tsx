'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * 右下角的 AI 问答（对应老师「能答 ≠ 敢用」：回答带证据与限制）。
 *
 * 与完整版 /chat 的区别：这里是单列的小面板，专注「对着当前项目问一句」，
 * 历史会话、项目、技能仍可在 /chat 里管理，这里不重复铺开。
 * 数据同样走 /api/chat：每次调用写 ai_logs（含模型与成本），消息写 chat_messages。
 */

interface ModelSpec {
  id: string;
  label: string;
  note: string;
  speed: string;
  priceIn: number;
  priceOut: number;
  configured: boolean;
  reason?: string;
}

interface Msg {
  role: 'user' | 'assistant';
  text: string;
  evidence?: string[];
  limitations?: string[];
  traceId?: string;
  latencyMs?: number;
  model?: string;
  costUsd?: number;
}

export default function CompactChat({
  roleLabel,
  models,
  defaultModel,
  examples,
}: {
  roleLabel: string;
  models: ModelSpec[];
  defaultModel: string;
  examples: string[];
}) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [convId, setConvId] = useState<string | null>(null);
  const [model, setModel] = useState(defaultModel);
  const [modelOpen, setModelOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const modelSpec = models.find((m) => m.id === model);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [msgs, busy]);

  useEffect(() => {
    if (!modelOpen) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setModelOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setModelOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [modelOpen]);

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
          conversationId: convId ?? undefined,
          messages: next.map((m) => ({ role: m.role, content: m.text })),
          model,
          skill: 'general',
        }),
      });
      const j = await res.json();
      if (j.conversationId && !convId) setConvId(j.conversationId);

      if (!res.ok || !j.ok) {
        const detail: string = j.message ?? `请求失败（HTTP ${res.status}）`;
        setMsgs((cur) => [
          ...cur,
          { role: 'assistant', text: `（这次没答上来）${detail}`, limitations: j.limitations ?? ['本次调用失败，详见 ai_logs'] },
        ]);
        setError(detail);
      } else {
        setMsgs((cur) => [
          ...cur,
          {
            role: 'assistant',
            text: j.answer,
            evidence: j.evidence ?? [],
            limitations: j.limitations ?? [],
            traceId: j.traceId,
            latencyMs: j.latencyMs,
            model: j.model,
            costUsd: j.usage?.costUsd,
          },
        ]);
      }
    } catch (e) {
      setError((e as Error).message);
      setMsgs((cur) => [...cur, { role: 'assistant', text: `（这次没答上来）${(e as Error).message}` }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-line bg-white">
      <header className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
        <div className="min-w-0">
          <p className="truncate text-[12.5px] font-semibold">AI 问答</p>
          <p className="truncate text-[10px] text-slate-400">只读 · 不改数据 · {roleLabel}</p>
        </div>
        <span className="shrink-0 rounded-lg border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] text-amber-800">
          能答 ≠ 敢用
        </span>
      </header>

      <div ref={listRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {msgs.length === 0 && (
          <div className="space-y-2">
            <p className="text-[11.5px] text-slate-500">对着当前项目问：积压、字段、工时、规则都能查。</p>
            <div className="flex flex-wrap gap-1.5">
              {examples.slice(0, 4).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => send(s)}
                  className="rounded-lg border border-line bg-slate-50 px-2 py-1 text-[11px] text-slate-700 hover:bg-slate-100"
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
              <div className="max-w-[88%] whitespace-pre-wrap rounded-xl bg-brand px-3 py-2 text-[13px] text-white">{m.text}</div>
            </div>
          ) : (
            <div key={i} className="flex justify-start">
              <div className="max-w-[95%] space-y-2 rounded-xl border border-line bg-slate-50 px-3 py-2">
                <p className="whitespace-pre-wrap text-[13px] text-ink">{m.text}</p>
                {m.evidence && m.evidence.length > 0 && (
                  <details className="text-[11.5px]">
                    <summary className="cursor-pointer text-slate-500">证据（{m.evidence.length}）</summary>
                    <ul className="mt-1 space-y-0.5 pl-4 text-slate-600">
                      {m.evidence.map((e, k) => (
                        <li key={k} className="list-disc">{e}</li>
                      ))}
                    </ul>
                  </details>
                )}
                {m.limitations && m.limitations.length > 0 && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-900">
                    <span className="font-medium">限制：</span>
                    {m.limitations.join('；')}
                  </div>
                )}
                {(m.model || m.costUsd !== undefined) && (
                  <p className="font-mono text-[10px] text-slate-400">
                    {m.model ?? ''}
                    {m.latencyMs ? ` · ${(m.latencyMs / 1000).toFixed(1)}s` : ''}
                    {m.costUsd !== undefined ? ` · $${m.costUsd.toFixed(6)}` : ''}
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

      {error && <p className="px-3 pb-1 text-[11px] text-rose-700">{error}</p>}

      <div className="border-t border-line p-2">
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
          placeholder="问一个关于当前项目的问题…"
          className="w-full resize-none rounded-lg border border-line px-2 py-1.5 text-[13px] outline-none focus:border-brand/60"
        />
        <div className="mt-1.5 flex items-center justify-between gap-2" ref={wrapRef}>
          <div className="relative">
            <button
              type="button"
              onClick={() => setModelOpen((v) => !v)}
              className="flex items-center gap-1.5 rounded-lg border border-line bg-white px-2 py-1 text-[11px] text-slate-700 hover:bg-slate-50"
            >
              <span className={`inline-block h-1.5 w-1.5 rounded-full ${modelSpec?.configured ? 'bg-emerald-500' : 'bg-amber-500'}`} />
              {modelSpec?.label ?? model}
              <span className="text-slate-400">›</span>
            </button>
            {modelOpen && (
              <div className="absolute bottom-full left-0 z-20 mb-2 w-[320px] rounded-xl border border-line bg-white shadow-xl">
                <div className="border-b border-line px-3 py-2 text-[11px] text-slate-500">选择模型 · 只影响后续提问</div>
                <ul className="max-h-[280px] overflow-y-auto p-1">
                  {models.map((m) => (
                    <li key={m.id}>
                      <button
                        type="button"
                        disabled={!m.configured}
                        onClick={() => {
                          setModelOpen(false);
                          setModel(m.id);
                        }}
                        className={`w-full rounded-lg px-2 py-1.5 text-left ${m.id === model ? 'bg-brand/5' : m.configured ? 'hover:bg-slate-50' : 'opacity-55'}`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-[12px] font-medium text-ink">{m.label}</span>
                          <span className="rounded border border-line px-1 text-[10px] text-slate-500">{m.speed === '慢' ? '推理' : '快'}</span>
                        </div>
                        <p className="mt-0.5 text-[10px] text-slate-400">
                          ${m.priceIn} / ${m.priceOut} 每百万 tokens{m.configured ? '' : ` · ${m.reason ?? '未配置'}`}
                        </p>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => send(input)}
            disabled={busy || input.trim() === ''}
            className="shrink-0 rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
          >
            {busy ? '处理中…' : '发送'}
          </button>
        </div>
      </div>
    </div>
  );
}
