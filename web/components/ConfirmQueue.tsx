'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';

export type StepItem = {
  id: string;
  cardId: string;
  cardNo: string;
  drawingNo: string;
  partName: string;
  stepNo: string;
  stepName: string;
  content: string;
  unitTime: number | null;
  basis: string;
  needsConfirm: boolean;
  blocked: boolean;
};

export type FieldItem = {
  id: string;
  drawingId: string;
  drawingNo: string;
  partName: string;
  label: string;
  value: string;
  unit: string;
  confidence: number | null;
  route: string;
};

const ROUTE_TEXT: Record<string, string> = {
  auto: '高置信',
  yellow: '中置信',
  manual: '需人工',
};

function pct(v: number | null) {
  return v === null ? '—' : `${Math.round(v * 100)}%`;
}

export default function ConfirmQueue({ steps, fields }: { steps: StepItem[]; fields: FieldItem[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  const groups = useMemo(() => {
    const map = new Map<string, StepItem[]>();
    for (const s of steps) {
      const list = map.get(s.cardId) ?? [];
      list.push(s);
      map.set(s.cardId, list);
    }
    return [...map.entries()];
  }, [steps]);

  async function call(url: string, method: 'PATCH' | 'POST', body: unknown) {
    const r = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.ok === false) throw new Error(j.message || `HTTP ${r.status}`);
    return j;
  }

  async function run(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    setErr(null);
    try {
      await fn();
      router.refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
      setEditing(null);
    }
  }

  const confirmStep = (s: StepItem) =>
    run(s.id, () =>
      call(`/api/cards/${s.cardId}/steps/${s.id}`, 'PATCH', { step_status: 'confirmed' })
    );

  const saveStepTime = (s: StepItem) =>
    run(s.id, async () => {
      const n = Number(draft);
      if (!Number.isFinite(n) || n < 0) throw new Error('工时必须是非负数字');
      await call(`/api/cards/${s.cardId}/steps/${s.id}`, 'PATCH', { unit_time_min: n });
    });

  const confirmField = (f: FieldItem) =>
    run(f.id, () =>
      call(`/api/drawings/${f.drawingId}/review`, 'POST', {
        updates: [{ id: f.id, action: 'confirm' }],
      })
    );

  const saveField = (f: FieldItem) =>
    run(f.id, async () => {
      const v = draft.trim();
      if (!v) throw new Error('值不能为空；图上确实没有，请到核对页点「图上无此项」');
      await call(`/api/drawings/${f.drawingId}/review`, 'POST', {
        updates: [{ id: f.id, action: 'confirm', field_value: v }],
      });
    });

  const confirmGroup = (list: StepItem[]) =>
    run(`g:${list[0].cardId}`, async () => {
      for (const s of list) {
        await call(`/api/cards/${s.cardId}/steps/${s.id}`, 'PATCH', { step_status: 'confirmed' });
      }
    });

  if (steps.length === 0 && fields.length === 0) {
    return (
      <div className="card border-dashed p-12 text-center">
        <p className="text-sm font-medium text-slate-700">没有待确认项</p>
        <p className="mt-1 text-sm text-muted">自动流水线跑完的都已经带上依据并确认过了。</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {err && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] text-rose-700">
          {err}
        </div>
      )}

      {groups.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-baseline justify-between">
            <h2 className="text-[13px] font-medium uppercase tracking-wider text-slate-500">
              工序 · 没有依据或规则要人拍板
            </h2>
            <span className="text-[12px] text-slate-400">改工时等于改内容，会自动记为「已修改」</span>
          </div>

          {groups.map(([cardId, list]) => (
            <div key={cardId} className="card overflow-hidden">
              <div className="flex flex-wrap items-center gap-2 border-b border-line bg-slate-50/60 px-4 py-2.5">
                <span className="font-mono text-[12.5px] text-slate-700">{list[0].cardNo}</span>
                <span className="text-[12.5px] text-slate-500">
                  {list[0].drawingNo}
                  {list[0].partName ? ` · ${list[0].partName}` : ''}
                </span>
                {list[0].blocked && (
                  <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[11px] text-rose-700">
                    有规则阻断，先看卡页
                  </span>
                )}
                <span className="ml-auto text-[12px] text-slate-500">{list.length} 处</span>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => confirmGroup(list)}
                  className="rounded-md border border-line px-2 py-1 text-[12px] text-slate-600 transition hover:bg-white disabled:opacity-40"
                >
                  {busy === `g:${cardId}` ? '提交中…' : '本卡全采纳'}
                </button>
              </div>

              <div className="divide-y divide-line">
                {list.map((s) => (
                  <div key={s.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
                    <div className="w-10 shrink-0 pt-0.5 font-mono text-[12.5px] text-slate-500">
                      {s.stepNo}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-[13.5px] font-medium text-slate-800">
                        {s.stepName}
                        {s.needsConfirm && (
                          <span className="ml-2 rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-normal text-amber-700">
                            无依据
                          </span>
                        )}
                      </div>
                      {s.content && (
                        <div className="mt-0.5 text-[12.5px] leading-relaxed text-slate-600">{s.content}</div>
                      )}
                      {s.basis && <div className="mt-0.5 text-[12px] text-slate-400">依据：{s.basis}</div>}
                    </div>

                    <div className="flex shrink-0 items-center gap-2 pt-0.5">
                      {editing === s.id ? (
                        <>
                          <input
                            autoFocus
                            value={draft}
                            onChange={(e) => setDraft(e.target.value)}
                            inputMode="decimal"
                            className="w-20 rounded-md border border-line px-2 py-1 text-right text-[12.5px] tabular-nums outline-none focus:border-slate-400"
                            placeholder="工时"
                          />
                          <span className="text-[12px] text-slate-400">min</span>
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => saveStepTime(s)}
                            className="rounded-md bg-ink px-2 py-1 text-[12px] text-white disabled:opacity-40"
                          >
                            存
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditing(null)}
                            className="text-[12px] text-slate-400 hover:text-slate-600"
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="w-14 text-right text-[12.5px] tabular-nums text-slate-600">
                            {s.unitTime === null ? '—' : `${s.unitTime} min`}
                          </span>
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => confirmStep(s)}
                            className="rounded-md border border-line px-2.5 py-1 text-[12px] text-slate-700 transition hover:bg-slate-50 disabled:opacity-40"
                          >
                            {busy === s.id ? '…' : '采纳'}
                          </button>
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => {
                              setEditing(s.id);
                              setDraft(s.unitTime === null ? '' : String(s.unitTime));
                            }}
                            className="rounded-md px-1.5 py-1 text-[12px] text-slate-400 transition hover:text-slate-700 disabled:opacity-40"
                          >
                            改
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </section>
      )}

      {fields.length > 0 && (
        <section className="space-y-2">
          <div className="flex items-baseline justify-between">
            <h2 className="text-[13px] font-medium uppercase tracking-wider text-slate-500">字段 · 关键项或低置信</h2>
            <span className="text-[12px] text-slate-400">空值不能确认，图上真没有请到核对页标「无此项」</span>
          </div>

          <div className="card overflow-hidden">
            <div className="divide-y divide-line">
              {fields.map((f) => (
                <div key={f.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                  <span className="w-40 shrink-0 truncate font-mono text-[12px] text-slate-500">
                    {f.drawingNo}
                  </span>
                  <span className="w-24 shrink-0 text-[12.5px] text-slate-600">{f.label}</span>

                  {editing === f.id ? (
                    <input
                      autoFocus
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      className="min-w-0 flex-1 rounded-md border border-line px-2 py-1 text-[13px] outline-none focus:border-slate-400"
                    />
                  ) : (
                    <span className="min-w-0 flex-1 truncate text-[13px] text-slate-800">
                      {f.value || <span className="text-slate-400">（空）</span>}
                    </span>
                  )}

                  <span className="w-12 shrink-0 text-right text-[12px] tabular-nums text-slate-400">
                    {pct(f.confidence)}
                  </span>
                  <span
                    className={`w-14 shrink-0 text-center text-[11px] ${
                      f.route === 'manual' ? 'text-amber-700' : 'text-slate-500'
                    }`}
                  >
                    {ROUTE_TEXT[f.route] ?? '需人工'}
                  </span>

                  {editing === f.id ? (
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => saveField(f)}
                        className="rounded-md bg-ink px-2 py-1 text-[12px] text-white disabled:opacity-40"
                      >
                        存
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditing(null)}
                        className="text-[12px] text-slate-400 hover:text-slate-600"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled={busy !== null || !f.value}
                        onClick={() => confirmField(f)}
                        className="rounded-md border border-line px-2.5 py-1 text-[12px] text-slate-700 transition hover:bg-slate-50 disabled:opacity-40"
                      >
                        {busy === f.id ? '…' : '采纳'}
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => {
                          setEditing(f.id);
                          setDraft(f.value);
                        }}
                        className="rounded-md px-1.5 py-1 text-[12px] text-slate-400 transition hover:text-slate-700 disabled:opacity-40"
                      >
                        改
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
