'use client';

import { useEffect, useMemo, useState } from 'react';

/* ============================ 一、依据抽屉 ============================ */

export type EvidenceRow = {
  图号: string;
  字段键: string;
  字段: string;
  值: string;
  数值: string | number;
  上偏差: string | number;
  下偏差: string | number;
  单位: string;
  置信度: string | number;
  依据来源: string;
  原文: string;
  人工状态: string;
  id?: string;
  route?: string | null;
  pageNo?: number;
  bbox?: number[] | null;
  核对备注?: string;
};

function confExplain(conf: number | null): { text: string; tone: string } {
  if (conf === null) return { text: '图上没有这一项（按规则留空，不补全）', tone: 'text-slate-500' };
  if (conf >= 0.85) return { text: '原文清晰、唯一，可以直接采信', tone: 'text-emerald-700' };
  if (conf >= 0.7) return { text: '看得到，但存在第二种读法，建议核一眼', tone: 'text-amber-700' };
  if (conf >= 0.5) return { text: '被线压 / 模糊 / 多候选，重点核对', tone: 'text-amber-800' };
  return { text: '靠语境猜的，不能直接采信', tone: 'text-rose-700' };
}

export function EvidenceDrawer(props: {
  row: EvidenceRow | null;
  drawingId: string | null;
  drawingName: string;
  onClose: () => void;
}) {
  const { row, drawingId, drawingName, onClose } = props;
  const [src, setSrc] = useState<{ url: string; isPdf: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null);
  const [zoomBox, setZoomBox] = useState(true);

  useEffect(() => {
    if (!row || !drawingId) return;
    let alive = true;
    setSrc(null);
    setErr(null);
    setNat(null);
    fetch(`/api/drawings/${drawingId}/image`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => {
        if (!alive) return;
        if (!j.ok) throw new Error(j.message ?? '取图失败');
        setSrc({ url: j.url as string, isPdf: Boolean(j.isPdf) });
      })
      .catch((e) => alive && setErr((e as Error).message));
    return () => {
      alive = false;
    };
  }, [row, drawingId]);

  useEffect(() => {
    function esc(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  if (!row) return null;

  const conf = typeof row.置信度 === 'number' ? row.置信度 : row.置信度 === '' ? null : Number(row.置信度);
  const expl = confExplain(Number.isFinite(conf as number) ? (conf as number) : null);
  const b = row.bbox && row.bbox.length === 4 ? row.bbox : null;

  // 局部放大：把 bbox 那一片铺满 300×210，靠 transform 缩放 + 平移
  const crop = (() => {
    if (!b || !nat) return null;
    const bw = Math.max(24, b[2] - b[0]);
    const bh = Math.max(18, b[3] - b[1]);
    const s = Math.min(300 / bw, 210 / bh, 4);
    return { s, x: b[0], y: b[1] };
  })();

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <button aria-label="关闭" onClick={onClose} className="absolute inset-0 bg-slate-900/30 backdrop-blur-[1px]" />
      <aside className="relative flex h-full w-full max-w-[420px] flex-col overflow-y-auto bg-white shadow-2xl">
        <div className="sticky top-0 z-10 flex items-start gap-2 border-b border-line bg-white/95 px-4 py-3 backdrop-blur">
          <div className="min-w-0 flex-1">
            <div className="text-[10px] uppercase tracking-[0.18em] text-slate-400">判定依据 · EVIDENCE</div>
            <h3 className="mt-0.5 truncate text-sm font-semibold">{row.字段}</h3>
            <p className="mt-0.5 truncate text-[11px] text-slate-400">{drawingName}</p>
          </div>
          <button onClick={onClose} className="rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-slate-100">
            关闭
          </button>
        </div>

        <div className="space-y-3 px-4 py-3">
          <div className="rounded-lg border border-line bg-slate-50/70 px-3 py-2">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[10px] text-slate-400">抽取值</span>
              <span className="text-[10px] text-slate-400">{row.依据来源 || '—'}</span>
            </div>
            <div className="mt-0.5 break-all text-lg font-semibold tabular-nums">
              {row.值 || <span className="text-sm font-normal text-slate-400">未抽到</span>}
              {row.单位 ? <span className="ml-1 text-xs font-normal text-slate-500">{row.单位}</span> : null}
            </div>
            {(row.上偏差 !== '' || row.下偏差 !== '') && (
              <div className="mt-0.5 text-[11px] tabular-nums text-slate-500">
                上偏差 {row.上偏差} / 下偏差 {row.下偏差}
              </div>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-slate-500">图上位置</span>
              {b && (
                <button onClick={() => setZoomBox((v) => !v)} className="text-[10px] text-brand hover:underline">
                  {zoomBox ? '看整张' : '看局部'}
                </button>
              )}
            </div>
            <div className="relative mt-1.5 flex min-h-[210px] items-center justify-center overflow-hidden rounded-lg border border-line bg-slate-100">
              {err && <span className="px-3 text-center text-[11px] text-rose-600">{err}</span>}
              {!src && !err && <span className="text-[11px] text-slate-400">取图中…</span>}
              {src?.isPdf && (
                <a href={src.url} target="_blank" rel="noreferrer" className="btn btn-sm">
                  这是 PDF，新窗口打开
                </a>
              )}
              {src && !src.isPdf && (
                <>
                  {/* 没有坐标（豆包直读常不返回 bbox）或有框但要看整张：给整图，有框就叠红框 */}
                  {(!b || !zoomBox) && (
                    <div className="relative flex flex-col items-center">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={src.url}
                        alt="图纸"
                        className="max-h-[300px] w-auto"
                        onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                      />
                      {b && nat && (
                        <span
                          className="absolute rounded-sm border-2 border-rose-500 bg-rose-500/10"
                          style={{
                            left: `${(b[0] / nat.w) * 100}%`,
                            top: `${(b[1] / nat.h) * 100}%`,
                            width: `${((b[2] - b[0]) / nat.w) * 100}%`,
                            height: `${((b[3] - b[1]) / nat.h) * 100}%`,
                          }}
                        />
                      )}
                      {!b && (
                        <span className="absolute bottom-1 left-1 rounded bg-white/85 px-1.5 py-0.5 text-[9px] text-slate-500">
                          这条没有坐标，给的是整张图
                        </span>
                      )}
                    </div>
                  )}
                  {/* 局部放大 */}
                  {zoomBox && b && (
                    <div className="relative h-[210px] w-[300px] overflow-hidden bg-white">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={src.url}
                        alt="局部"
                        style={{
                          width: nat?.w ?? 'auto',
                          height: nat?.h ?? 'auto',
                          transformOrigin: 'top left',
                          transform: crop ? `translate(${-crop.x * crop.s}px, ${-crop.y * crop.s}px) scale(${crop.s})` : 'none',
                        }}
                        onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
            <p className="mt-1 text-[10px] leading-relaxed text-slate-400">
              {b ? `坐标 [${b.map((n) => Math.round(n)).join(', ')}]，第 ${row.pageNo ?? 1} 页` : '无坐标'}
            </p>
          </div>

          <div className="rounded-lg border border-line px-3 py-2">
            <div className="text-[10px] text-slate-400">图面原文</div>
            <div className="mt-0.5 break-all text-xs text-slate-700">{row.原文 || <span className="text-slate-400">—</span>}</div>
          </div>

          <div className="rounded-lg border border-line px-3 py-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] text-slate-400">置信度</span>
              <span className="text-xs font-semibold tabular-nums">
                {Number.isFinite(conf as number) ? `${Math.round((conf as number) * 100)}%` : '—'}
              </span>
            </div>
            <p className={`mt-1 text-[11px] leading-relaxed ${expl.tone}`}>{expl.text}</p>
          </div>

          {row.核对备注 ? (
            <div className="rounded-lg border border-line px-3 py-2">
              <div className="text-[10px] text-slate-400">核对备注</div>
              <div className="mt-0.5 text-xs text-slate-700">{row.核对备注}</div>
            </div>
          ) : null}

          <p className="rounded-lg bg-amber-50 px-3 py-2 text-[10px] leading-relaxed text-amber-800">
            依据只用于判断，不构成结论：确认/改值仍要人点，AI 不代签。
          </p>
        </div>
      </aside>
    </div>
  );
}

/* ============================ 二、参数与口径 ============================ */

export type ParamItem = {
  key: string;
  label: string;
  value: string;
  scope: string;
  source: string;
  note: string;
};

export type ParamReq = {
  id: string;
  key: string;
  label: string;
  from: string;
  to: string;
  reason: string;
  by: string;
  at: string;
  status: string;
};

export function ParamCard(props: { params: ParamItem[]; requests: ParamReq[]; onSubmitted: (r: ParamReq) => void }) {
  const { params, requests, onSubmitted } = props;
  const [editing, setEditing] = useState<ParamItem | null>(null);
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  async function submit() {
    if (!editing) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch('/api/desk/param-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: editing.key, to, reason }),
      });
      const j = await res.json();
      if (!j.ok) throw new Error(j.message ?? '提交失败');
      onSubmitted(j.item as ParamReq);
      setMsg({ kind: 'ok', text: '已登记为待批。当前生效值不变——改完 .env.local 并重启才生效。' });
      setEditing(null);
      setTo('');
      setReason('');
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const pending = requests.filter((r) => r.status === '待批').length;

  return (
    <div className="card">
      <div className="card-head">
        <h2 className="card-title">参数与口径</h2>
        <span className="text-[10px] text-slate-400">{pending > 0 ? `${pending} 条待批` : '当前生效值'}</span>
      </div>
      <ul className="divide-y divide-line">
        {params.map((p) => (
          <li key={p.key} className="px-3 py-2">
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate text-[11px] text-slate-600">{p.label}</span>
              <span className="shrink-0 text-xs font-semibold tabular-nums">{p.value}</span>
            </div>
            <div className="mt-0.5 flex items-center justify-between gap-2">
              <span className="truncate text-[10px] text-slate-400" title={p.note}>
                {p.scope} · {p.source}
              </span>
              <button
                onClick={() => {
                  setEditing(p);
                  setTo(p.value);
                  setReason('');
                  setMsg(null);
                }}
                className="shrink-0 text-[10px] text-brand hover:underline"
              >
                申请改
              </button>
            </div>
          </li>
        ))}
      </ul>

      {msg && (
        <div className={`mx-3 mb-3 rounded-md px-2 py-1.5 text-[10px] ${msg.kind === 'ok' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
          {msg.text}
        </div>
      )}

      {requests.length > 0 && (
        <div className="border-t border-line px-3 py-2">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">最近申请</div>
          <ul className="mt-1 space-y-1">
            {requests.slice(0, 3).map((r) => (
              <li key={r.id} className="truncate text-[10px] text-slate-500">
                {r.label}：{r.from} → {r.to} · {r.by} · {r.status}
              </li>
            ))}
          </ul>
        </div>
      )}

      {editing && (
        <div className="fixed inset-0 z-50 grid place-items-center p-4">
          <button aria-label="关闭" onClick={() => setEditing(null)} className="absolute inset-0 bg-slate-900/30" />
          <div className="relative w-full max-w-md rounded-xl2 border border-line bg-white p-4 shadow-2xl">
            <h3 className="text-sm font-semibold">申请修改：{editing.label}</h3>
            <p className="mt-1 text-[11px] text-slate-500">{editing.note}</p>
            <div className="mt-3 space-y-2">
              <label className="block text-[11px] text-slate-600">
                新值（当前 {editing.value}）
                <input value={to} onChange={(e) => setTo(e.target.value)} className="field mt-1 !py-1.5 text-xs" />
              </label>
              <label className="block text-[11px] text-slate-600">
                为什么改（至少 10 字，会给下一个人看）
                <textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  rows={3}
                  placeholder="例：30 张变体贴图里 0.7 会放过太多低置信尺寸，改成 0.75 后再测一轮"
                  className="field mt-1 text-xs"
                />
              </label>
            </div>
            <p className="mt-2 rounded-md bg-amber-50 px-2 py-1.5 text-[10px] leading-relaxed text-amber-800">
              提交只登记申请，不改当前值。改阈值会影响评测口径，必须整批复跑才可比。
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <button onClick={() => setEditing(null)} className="btn btn-sm">
                取消
              </button>
              <button onClick={submit} disabled={busy} className="btn btn-primary btn-sm disabled:opacity-40">
                {busy ? '提交中…' : '提交申请'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ============================ 三、错例经验库 ============================ */

export type CaseItem = {
  id: string;
  drawingId: string;
  drawingNo: string;
  partName: string;
  fieldKey: string;
  fieldLabel: string;
  machineValue: string;
  humanValue: string;
  note: string;
  status: string;
  /** 自动归因：多抽 / 漏抽 / 值错。不靠人填，从数据本身推出来 */
  kind: string;
  confidence: number | null;
  at: string;
};

export function CaseLibrary(props: { cases: CaseItem[] }) {
  const { cases } = props;
  const [open, setOpen] = useState(false);

  const rank = useMemo(() => {
    const m = new Map<string, { label: string; n: number; rejected: number }>();
    for (const c of cases) {
      const cur = m.get(c.fieldKey) ?? { label: c.fieldLabel, n: 0, rejected: 0 };
      cur.n += 1;
      if (c.status === 'rejected') cur.rejected += 1;
      m.set(c.fieldKey, cur);
    }
    return [...m.entries()].map(([k, v]) => ({ key: k, ...v })).sort((a, b) => b.n - a.n);
  }, [cases]);

  const shown = open ? cases.slice(0, 40) : cases.slice(0, 5);

  return (
    <div className="card">
      <div className="card-head flex-wrap gap-2">
        <div>
          <h2 className="card-title">错例经验库</h2>
          <p className="mt-0.5 text-[10px] text-slate-400">
            从核对台账自动聚合：AI 给错/给偏的每一条都在这里，不用另填表
          </p>
        </div>
        <span className="ml-auto text-[10px] text-slate-400">{cases.length} 条</span>
      </div>

      {rank.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-3 pb-2">
          {rank.slice(0, 6).map((r) => (
            <span key={r.key} className="tag bg-slate-100 text-slate-600">
              {r.label} <span className="ml-0.5 font-semibold tabular-nums">{r.n}</span>
            </span>
          ))}
        </div>
      )}

      <ul className="divide-y divide-line">
        {shown.map((c) => (
          <li key={c.id} className="px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-[11px] font-medium">{c.drawingNo}</span>
              <span className={`tag shrink-0 ${c.status === 'rejected' ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-700'}`}>
                {c.status === 'rejected' ? '图上无此项' : '人工改正'}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-baseline gap-1.5 text-[11px]">
              <span className="text-slate-500">{c.fieldLabel}</span>
              <span className="tag bg-slate-100 !px-1 !py-0 text-[9px] text-slate-500">{c.kind}</span>
              <span className="rounded bg-rose-50 px-1 py-0.5 tabular-nums text-rose-700 line-through decoration-rose-300">
                {c.machineValue || '（空）'}
              </span>
              <span className="text-slate-300">→</span>
              <span className="rounded bg-emerald-50 px-1 py-0.5 font-medium tabular-nums text-emerald-700">
                {c.humanValue || '（删除）'}
              </span>
              {c.confidence !== null && (
                <span className="text-[10px] text-slate-400">原置信 {Math.round(c.confidence * 100)}%</span>
              )}
            </div>
            {c.note && <p className="mt-0.5 line-clamp-2 text-[10px] text-slate-500">原因：{c.note}</p>}
          </li>
        ))}
        {cases.length === 0 && (
          <li className="px-3 py-6 text-center text-[11px] text-slate-400">
            还没有错例。等有人驳回或改值，这里会自动长出来。
          </li>
        )}
      </ul>

      {cases.length > 5 && (
        <div className="border-t border-line px-3 py-2">
          <button onClick={() => setOpen((v) => !v)} className="text-[11px] text-brand hover:underline">
            {open ? '收起' : `展开全部 ${cases.length} 条`}
          </button>
        </div>
      )}
      <p className="border-t border-line px-3 py-2 text-[10px] leading-relaxed text-slate-400">
        用法：同一字段反复出错 → 改 prompt 或加规则 → 记下版本号 → 整批复跑。没有回灌的错例库只是台账。
      </p>
    </div>
  );
}
