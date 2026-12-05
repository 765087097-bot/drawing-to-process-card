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

/** 尺寸与公差：多行合成一张表，一屏看全、一次提交 */
export type DimensionItem = {
  id: string;
  drawingId: string;
  drawingNo: string;
  partName: string;
  seq: number;
  nominal: number | null;
  tolUpper: number | null;
  tolLower: number | null;
  unit: string;
  raw: string;
  confidence: number | null;
};

const ROUTE_TEXT: Record<string, string> = {
  auto: '高置信',
  yellow: '中置信',
  manual: '需人工',
};

function pct(v: number | null) {
  return v === null ? '—' : `${Math.round(v * 100)}%`;
}

export default function ConfirmQueue({
  steps,
  fields,
  dims,
}: {
  steps: StepItem[];
  fields: FieldItem[];
  dims: DimensionItem[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [dimEdits, setDimEdits] = useState<
    Record<string, { nominal: string; tolUpper: string; tolLower: string; unit: string }>
  >({});

  const dimGroups = useMemo(() => {
    const map = new Map<string, DimensionItem[]>();
    for (const d of dims) {
      const list = map.get(d.drawingId) ?? [];
      list.push(d);
      map.set(d.drawingId, list);
    }
    return [...map.entries()];
  }, [dims]);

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

  const fmtNum = (v: number | null) => (v === null ? '' : String(v));
  const editOf = (d: DimensionItem) =>
    dimEdits[d.id] ?? {
      nominal: fmtNum(d.nominal),
      tolUpper: fmtNum(d.tolUpper),
      tolLower: fmtNum(d.tolLower),
      unit: d.unit,
    };
  const setEdit = (d: DimensionItem, patch: Partial<{ nominal: string; tolUpper: string; tolLower: string; unit: string }>) =>
    setDimEdits((prev) => ({ ...prev, [d.id]: { ...editOf(d), ...patch } }));
  const isDirty = (d: DimensionItem) => {
    const e = dimEdits[d.id];
    if (!e) return false;
    return (
      e.nominal !== fmtNum(d.nominal) ||
      e.tolUpper !== fmtNum(d.tolUpper) ||
      e.tolLower !== fmtNum(d.tolLower) ||
      e.unit !== d.unit
    );
  };

  /** 一张图纸的尺寸表一次提交：改过的带新值，没改的只确认 */
  const submitDims = (drawingId: string, list: DimensionItem[]) =>
    run(`d:${drawingId}`, async () => {
      const blank = list.filter((d) => {
        const e = editOf(d);
        return !e.nominal.trim();
      });
      if (blank.length > 0) {
        throw new Error(`有 ${blank.length} 条尺寸没有公称值，确认不了；图上确实没有请点该行「无此项」`);
      }
      const updates = list.map((d) => {
        const e = editOf(d);
        if (!isDirty(d)) return { id: d.id, action: 'confirm' as const };
        return {
          id: d.id,
          action: 'confirm' as const,
          value_num: e.nominal.trim(),
          tol_upper: e.tolUpper.trim(),
          tol_lower: e.tolLower.trim(),
          unit: e.unit.trim(),
        };
      });
      await call(`/api/drawings/${drawingId}/review`, 'POST', { updates });
      setDimEdits((prev) => {
        const next = { ...prev };
        for (const d of list) delete next[d.id];
        return next;
      });
    });

  const rejectDim = (d: DimensionItem) =>
    run(d.id, () =>
      call(`/api/drawings/${d.drawingId}/review`, 'POST', {
        updates: [{ id: d.id, action: 'reject' }],
      })
    );

  if (steps.length === 0 && fields.length === 0 && dims.length === 0) {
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

      {dimGroups.length > 0 && (
        <section className="space-y-2">
          <div className="flex items-baseline justify-between">
            <h2 className="text-[13px] font-medium uppercase tracking-wider text-slate-500">
              尺寸与公差 · 一表一次核完
            </h2>
            <span className="text-[12px] text-slate-400">
              公称值 / 上下偏差都可直接改，改完一起提交；只确认不改也可
            </span>
          </div>

          {dimGroups.map(([drawingId, list]) => {
            const dirty = list.filter(isDirty).length;
            return (
              <div key={drawingId} className="card overflow-hidden">
                <div className="flex flex-wrap items-center gap-2 border-b border-line bg-slate-50/60 px-4 py-2.5">
                  <span className="font-mono text-[12.5px] text-slate-700">{list[0].drawingNo}</span>
                  <span className="text-[12.5px] text-slate-500">
                    {list[0].partName ? list[0].partName : ''}
                  </span>
                  <span className="ml-auto text-[12px] text-slate-500">
                    {list.length} 条{dirty > 0 ? ` · 改了 ${dirty} 条` : ''}
                  </span>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => submitDims(drawingId, list)}
                    className="rounded-md bg-ink px-2.5 py-1 text-[12px] text-white transition disabled:opacity-40"
                  >
                    {busy === `d:${drawingId}` ? '提交中…' : '确认本表'}
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-[12.5px]">
                    <thead>
                      <tr className="border-b border-line text-left text-[11px] uppercase tracking-wider text-slate-400">
                        <th className="px-3 py-1.5 font-medium">序</th>
                        <th className="px-3 py-1.5 font-medium">图上原文</th>
                        <th className="px-3 py-1.5 font-medium">公称值</th>
                        <th className="px-3 py-1.5 font-medium">上偏差</th>
                        <th className="px-3 py-1.5 font-medium">下偏差</th>
                        <th className="px-3 py-1.5 font-medium">单位</th>
                        <th className="px-3 py-1.5 font-medium">置信</th>
                        <th className="px-3 py-1.5 font-medium"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {list.map((d) => {
                        const e = editOf(d);
                        return (
                          <tr key={d.id} className="border-b border-line last:border-0">
                            <td className="px-3 py-1.5 tabular-nums text-slate-400">{d.seq}</td>
                            <td className="max-w-[180px] truncate px-3 py-1.5 text-slate-500" title={d.raw}>
                              {d.raw || '—'}
                            </td>
                            <td className="px-2 py-1">
                              <input
                                value={e.nominal}
                                onChange={(ev) => setEdit(d, { nominal: ev.target.value })}
                                inputMode="decimal"
                                className="w-20 rounded border border-line px-1.5 py-1 text-right tabular-nums outline-none focus:border-slate-400"
                              />
                            </td>
                            <td className="px-2 py-1">
                              <input
                                value={e.tolUpper}
                                onChange={(ev) => setEdit(d, { tolUpper: ev.target.value })}
                                inputMode="decimal"
                                placeholder="+"
                                className="w-16 rounded border border-line px-1.5 py-1 text-right tabular-nums outline-none focus:border-slate-400"
                              />
                            </td>
                            <td className="px-2 py-1">
                              <input
                                value={e.tolLower}
                                onChange={(ev) => setEdit(d, { tolLower: ev.target.value })}
                                inputMode="decimal"
                                placeholder="−"
                                className="w-16 rounded border border-line px-1.5 py-1 text-right tabular-nums outline-none focus:border-slate-400"
                              />
                            </td>
                            <td className="px-2 py-1">
                              <input
                                value={e.unit}
                                onChange={(ev) => setEdit(d, { unit: ev.target.value })}
                                className="w-12 rounded border border-line px-1.5 py-1 text-center outline-none focus:border-slate-400"
                              />
                            </td>
                            <td className="px-3 py-1.5 tabular-nums text-slate-400">{pct(d.confidence)}</td>
                            <td className="px-3 py-1.5 text-right">
                              <button
                                type="button"
                                disabled={busy !== null}
                                onClick={() => rejectDim(d)}
                                className="text-[11.5px] text-slate-400 transition hover:text-rose-600 disabled:opacity-40"
                              >
                                无此项
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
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
