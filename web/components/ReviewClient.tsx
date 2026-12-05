'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

export interface FieldRowData {
  id: string;
  field_key: string;
  field_label: string | null;
  field_value: string | null;
  raw_text: string | null;
  value_type: string;
  value_num: number | null;
  tol_upper: number | null;
  tol_lower: number | null;
  unit: string | null;
  is_key_field: boolean;
  confidence: number | null;
  route: string;
  review_status: string;
  corrected_value: string | null;
  review_note: string | null;
  page_no: number | null;
  bbox: number[] | null;
}

interface Draft {
  value: string;
  num: string;
  up: string;
  low: string;
  unit: string;
}

interface Row extends FieldRowData {
  draft: Draft;
  base: Draft;
}

interface DrawingMeta {
  id: string;
  file_name: string;
  drawing_no: string | null;
  part_name: string | null;
  status: string;
  page_count: number;
  avg_confidence: number | null;
}

const STATUS_TAG: Record<string, { text: string; cls: string }> = {
  pending: { text: '待确认', cls: 'bg-slate-100 text-slate-600' },
  confirmed: { text: '已确认', cls: 'bg-emerald-50 text-emerald-700' },
  corrected: { text: '已修正', cls: 'bg-blue-50 text-blue-700' },
  rejected: { text: '图上无此项', cls: 'bg-slate-200 text-slate-500' },
};

const ROUTE_TAG: Record<string, { text: string; cls: string }> = {
  auto: { text: '自动', cls: 'tag-auto' },
  yellow: { text: '待看', cls: 'tag-yellow' },
  manual: { text: '必须人工', cls: 'tag-manual' },
};

function draftOf(f: FieldRowData): Draft {
  return {
    // 人工改过的值在 corrected_value，AI 原值留在 field_value（用于算准确率）——编辑框显示"当前生效值"
    value: (f.corrected_value ?? f.field_value) ?? '',
    num: f.value_num === null ? '' : String(f.value_num),
    up: f.tol_upper === null ? '' : String(f.tol_upper),
    low: f.tol_lower === null ? '' : String(f.tol_lower),
    unit: f.unit ?? '',
  };
}

function sameDraft(a: Draft, b: Draft) {
  return a.value === b.value && a.num === b.num && a.up === b.up && a.low === b.low && a.unit === b.unit;
}

/** 尺寸行只提交真正改过的键：全部提交会把"原文写法"与"拼装写法"的差异误判成人工修正 */
function patchOf(row: Row) {
  const patch: Record<string, unknown> = {};
  const d = row.draft;
  const b = row.base;
  if (row.value_type === 'dimension') {
    if (d.num !== b.num) patch.value_num = d.num === '' ? null : Number(d.num);
    if (d.up !== b.up) patch.tol_upper = d.up === '' ? null : Number(d.up);
    if (d.low !== b.low) patch.tol_lower = d.low === '' ? null : Number(d.low);
    if (d.unit !== b.unit) patch.unit = d.unit === '' ? null : d.unit;
    if (d.num !== b.num || d.up !== b.up || d.low !== b.low) {
      if (d.num === '') {
        patch.field_value = null;
      } else {
        const parts = [d.num];
        if (d.up !== '' || d.low !== '') parts.push(`+${d.up || '0'}/${d.low || '0'}`);
        patch.field_value = parts.join(' ');
      }
    }
  } else if (d.value !== b.value) {
    patch.field_value = d.value === '' ? null : d.value;
  }
  return patch;
}

/** 置信度色阶：与 route 三档一致，但更细，方便一眼扫出最该看的那几项 */
function confTone(c: number | null) {
  if (c === null) return { bar: 'bg-slate-200', text: 'text-slate-400', pct: 0 };
  const pct = Math.max(2, Math.min(100, Math.round(c * 100)));
  if (c >= 0.9) return { bar: 'bg-emerald-500', text: 'text-emerald-700', pct };
  if (c >= 0.7) return { bar: 'bg-amber-500', text: 'text-amber-700', pct };
  return { bar: 'bg-rose-500', text: 'text-rose-700', pct };
}

export default function ReviewClient({
  drawing,
  fields,
  previewUrl,
  isPdf,
}: {
  drawing: DrawingMeta;
  fields: FieldRowData[];
  previewUrl: string | null;
  isPdf: boolean;
}) {
  const [rows, setRows] = useState<Row[]>(() =>
    fields.map((f) => ({ ...f, draft: draftOf(f), base: draftOf(f) }))
  );
  const router = useRouter();
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [showBoxes, setShowBoxes] = useState(true);
  /** 尺寸表默认只显示带公差/配合的关键尺寸；普通尺寸靠"整表采纳"处理，
   *  否则 25 行普通尺寸会把 3 行关键公差挤出首屏。 */
  const [dimOnlyKey, setDimOnlyKey] = useState(true);
  /** 进入本页就计时：核对耗时是"净节省工时"的唯一可靠来源，不能靠人回忆填表 */
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const t0 = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  const imgRef = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

  const dirtyIds = useMemo(() => rows.filter((r) => !sameDraft(r.draft, r.base)).map((r) => r.id), [rows]);
  const pending = rows.filter((r) => r.review_status === 'pending').length;
  const done = rows.length - pending;
  const pctDone = rows.length === 0 ? 0 : Math.round((done / rows.length) * 100);
  const keyRows = rows.filter((r) => r.is_key_field && r.field_key !== 'dimension');
  const dimRows = rows.filter((r) => r.field_key === 'dimension');
  const otherRows = rows.filter((r) => !r.is_key_field && r.field_key !== 'dimension');
  const keyPending = keyRows.filter((r) => r.review_status === 'pending').length;
  const dimPending = dimRows.filter((r) => r.review_status === 'pending').length;

  /** 例外池只收"确实看不出来"的两类：抽成空值、置信度低于 0.70。
   *  关键字段、无坐标框都不再计入——前者是"常规要看的"，后者由行内"无框"小标提示，
   *  都算进例外会把池子撑到 39%，例外就失去筛选作用。 */
  const risky = rows.filter((r) => {
    if (r.review_status !== 'pending') return false;
    const empty = r.value_type === 'dimension' ? r.value_num === null : !r.field_value;
    return empty || (r.confidence ?? 0) < 0.7;
  });

  /** 整块采纳：一次性确认一组字段，跳过空值与已处理的 */
  async function confirmMany(target: Row[], label: string) {
    const picked = target.filter((r) => {
      if (r.review_status !== 'pending') return false;
      return r.value_type === 'dimension' ? r.draft.num !== '' : r.draft.value !== '';
    });
    if (picked.length === 0) {
      setMsg({ kind: 'err', text: `${label}：没有可采纳的字段（空值需单独标"图上无此项"）` });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const j = await post({
        updates: picked.map((r) => ({ id: r.id, action: 'confirm', ...patchOf(r) })),
      });
      applyResult(picked.map((r) => r.id), 'confirm');
      setMsg({
        kind: 'ok',
        text: `${label}已采纳 ${picked.length} 项${picked.length < target.length ? `，${target.length - picked.length} 项空值留待处理` : ''}${j.pending ? `，全局还剩 ${j.pending} 项` : ''}`,
      });
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  function patchDraft(id: string, part: Partial<Draft>) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, draft: { ...r.draft, ...part } } : r)));
  }

  function applyResult(ids: string[], action: 'save' | 'confirm' | 'reject' | 'correct') {
    setRows((prev) =>
      prev.map((r) => {
        if (!ids.includes(r.id)) return r;
        const status =
          action === 'confirm'
            ? sameDraft(r.draft, r.base)
              ? 'confirmed'
              : 'corrected'
            : action === 'reject'
              ? 'rejected'
              : r.review_status;
        return { ...r, review_status: status, base: r.draft };
      })
    );
  }

  async function post(body: unknown) {
    const r = await fetch(`/api/drawings/${drawing.id}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.message ?? `HTTP ${r.status}`);
    return j;
  }

  async function saveAll() {
    if (dirtyIds.length === 0) return;
    setBusy(true);
    setMsg(null);
    try {
      const updates = rows
        .filter((r) => dirtyIds.includes(r.id))
        .map((r) => ({ id: r.id, action: 'save', ...patchOf(r) }));
      await post({ updates });
      applyResult(dirtyIds, 'save');
      setMsg({ kind: 'ok', text: `已保存 ${updates.length} 个字段的修改（状态仍是待确认）` });
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function act(row: Row, action: 'confirm' | 'reject') {
    setBusy(true);
    setMsg(null);
    try {
      await post({ updates: [{ id: row.id, action, ...patchOf(row) }] });
      applyResult([row.id], action);
      setMsg({ kind: 'ok', text: action === 'confirm' ? '已确认该字段' : '已标记为图上无此项' });
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    setBusy(true);
    setMsg(null);
    try {
      if (dirtyIds.length > 0) {
        const updates = rows
          .filter((r) => dirtyIds.includes(r.id))
          .map((r) => ({ id: r.id, action: 'save', ...patchOf(r) }));
        await post({ updates });
        applyResult(dirtyIds, 'save');
      }
      const j = await post({ finish: true, durationSec: elapsed });
      setMsg({
        kind: 'ok',
        text: `核对完成，共 ${rows.length} 个字段已处理（待确认 ${j.pending}），本页用时 ${Math.floor(elapsed / 60)} 分 ${elapsed % 60} 秒。正在进入工序卡页…`,
      });
      // 核对完成后直接进入出卡页：生成是下一步唯一合理动作，避免工艺员回工作台再找入口
      router.push(`/drawings/${drawing.id}/card`);
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  function select(id: string) {
    setSelected(id);
    document.getElementById(`row-${id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  const boxes = rows.filter((r) => r.bbox && r.bbox.length === 4 && (r.page_no ?? 1) === 1);

  // 选中字段时把图面滚到对应框：图纸放大后不滚动就找不到框在哪
  useEffect(() => {
    if (!selected || !size) return;
    const r = rows.find((x) => x.id === selected);
    const b = r?.bbox;
    const el = canvasRef.current;
    if (!b || !el) return;
    const top = ((b[1] + b[3]) / 2 / size.h) * el.scrollHeight;
    const left = ((b[0] + b[2]) / 2 / size.w) * el.scrollWidth;
    el.scrollTo({ top: Math.max(0, top - el.clientHeight / 2), left: Math.max(0, left - el.clientWidth / 2), behavior: 'smooth' });
  }, [selected, size, rows]);

  // 注意：这里必须是普通函数而不是内嵌组件。
  // 内嵌组件每次渲染都是新类型，React 会卸载重挂，输入框会在每次按键后失焦。
  function shell(row: Row, children: ReactNode) {
    const st = STATUS_TAG[row.review_status] ?? STATUS_TAG.pending;
    const rt = ROUTE_TAG[row.route] ?? ROUTE_TAG.manual;
    const active = selected === row.id;
    const tone = confTone(row.confidence);
    return (
      <div
        key={row.id}
        id={`row-${row.id}`}
        onClick={() => setSelected(row.id)}
        className={`cursor-pointer rounded-xl2 border bg-white p-3 transition ${
          active ? 'border-brand shadow-pop ring-2 ring-brand/15' : 'border-line hover:border-slate-300 hover:shadow-card'
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold tracking-tight">{row.field_label ?? row.field_key}</span>
          {row.is_key_field && <span className="tag bg-rose-100 text-rose-700">关键 K1</span>}
          <span className={`tag ${rt.cls}`}>{rt.text}</span>
          <span className={`ml-auto tag ${st.cls}`}>{st.text}</span>
        </div>
        <div className="mt-2 flex items-center gap-2">
          <span className="h-1 flex-1 overflow-hidden rounded-full bg-slate-100">
            <span className={`block h-full rounded-full ${tone.bar}`} style={{ width: `${tone.pct}%` }} />
          </span>
          <span className={`text-[11px] tabular-nums ${tone.text}`}>
            {row.confidence === null ? '无置信度' : row.confidence.toFixed(2)}
          </span>
        </div>
        {children}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="card px-4 py-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <Link href="/" className="text-xs text-brand hover:underline">
              ← 回工作台
            </Link>
            <h1 className="mt-1 flex flex-wrap items-baseline gap-2 text-xl font-semibold tracking-tight">
              <span className="truncate">{drawing.drawing_no ?? drawing.file_name}</span>
              {drawing.part_name && <span className="text-sm font-normal text-muted">{drawing.part_name}</span>}
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
              <span className="truncate">{drawing.file_name}</span>
              <span>· {drawing.page_count} 页</span>
              <span>· 平均置信度 {drawing.avg_confidence ?? '—'}</span>
              <span className={`chip ${pending > 0 ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-emerald-200 bg-emerald-50 text-emerald-700'}`}>
                待确认 {pending}
              </span>
              {risky.length > 0 && (
                <span className="chip border-amber-300 bg-amber-50 text-amber-800" title="关键字段、空值、置信度低于 0.70">
                  高危例外 {risky.length}
                </span>
              )}
              <span className="chip border-slate-200 bg-slate-50 tabular-nums text-slate-600" title="本页核对耗时，用于统计净节省工时">
                本页用时 {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={saveAll} disabled={busy || dirtyIds.length === 0} className="btn">
              保存修改{dirtyIds.length > 0 ? `（${dirtyIds.length}）` : ''}
            </button>
            <button
              onClick={finish}
              disabled={busy || pending > 0}
              title={pending > 0 ? `还有 ${pending} 项待确认` : '完成核对'}
              className="btn btn-primary"
            >
              完成核对
            </button>
          </div>
        </div>
        <div className="mt-3 flex items-center gap-3">
          <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
            <span className="block h-full rounded-full bg-gradient-to-r from-brand to-accent transition-all" style={{ width: `${pctDone}%` }} />
          </span>
          <span className="text-[11px] tabular-nums text-slate-500">
            {done}/{rows.length} 已处理（{pctDone}%）
          </span>
        </div>
        {(keyPending > 0 || dimPending > 0) && (
          <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
            {keyPending > 0 && <span className="chip border-rose-200 bg-rose-50 text-rose-700">关键字段待确认 {keyPending}</span>}
            {dimPending > 0 && <span className="chip border-amber-200 bg-amber-50 text-amber-700">尺寸待确认 {dimPending}</span>}
          </div>
        )}
      </div>

      {msg && (
        <div
          className={`animate-fade-up rounded-lg border px-3 py-2 text-sm ${
            msg.kind === 'ok' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {msg.text}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,560px)]">
        {/* 左：图纸预览 + 证据框 */}
        <div className="lg:sticky lg:top-16 lg:self-start">
          <div className="card overflow-hidden">
            <div className="card-head !py-2">
              <h2 className="card-title">图纸证据</h2>
              {!isPdf && previewUrl && (
                <div className="flex items-center gap-1">
                  <button onClick={() => setShowBoxes((v) => !v)} className="btn btn-sm btn-ghost" title="显示/隐藏识别框">
                    {showBoxes ? '隐藏框' : '显示框'}
                  </button>
                  <span className="mx-1 h-px w-px" />
                  <button onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)))} className="btn btn-sm" aria-label="缩小">
                    −
                  </button>
                  <span className="w-12 text-center text-[11px] tabular-nums text-slate-500">{Math.round(zoom * 100)}%</span>
                  <button onClick={() => setZoom((z) => Math.min(4, +(z + 0.25).toFixed(2)))} className="btn btn-sm" aria-label="放大">
                    +
                  </button>
                  <button onClick={() => setZoom(1)} className="btn btn-sm btn-ghost">
                    适应
                  </button>
                </div>
              )}
            </div>
            <div className="p-2">
              {isPdf ? (
                previewUrl ? (
                  <iframe src={previewUrl} className="h-[72vh] w-full rounded-lg" title="图纸预览" />
                ) : (
                  <p className="p-6 text-sm text-slate-500">PDF 预览地址生成失败，请检查 Storage 权限。</p>
                )
              ) : previewUrl ? (
                <div ref={canvasRef} className="max-h-[72vh] overflow-auto rounded-lg bg-slate-50/70 p-1">
                  <div className="relative" style={{ width: `${zoom * 100}%` }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      ref={imgRef}
                      src={previewUrl}
                      alt="图纸"
                      className="block w-full rounded"
                      onLoad={(e) => {
                        const el = e.currentTarget;
                        setSize({ w: el.naturalWidth, h: el.naturalHeight });
                      }}
                    />
                    {size &&
                      showBoxes &&
                      boxes.map((r) => {
                        const b = r.bbox as number[];
                        const active = selected === r.id;
                        return (
                          <button
                            key={r.id}
                            onClick={() => select(r.id)}
                            title={`${r.field_label}: ${r.field_value ?? ''}`}
                            className={`absolute border transition ${
                              active
                                ? 'box-active z-10 border-2 border-brand bg-blue-400/25'
                                : 'border border-amber-400/70 bg-amber-200/10 hover:bg-amber-200/30'
                            }`}
                            style={{
                              left: `${(b[0] / size.w) * 100}%`,
                              top: `${(b[1] / size.h) * 100}%`,
                              width: `${((b[2] - b[0]) / size.w) * 100}%`,
                              height: `${((b[3] - b[1]) / size.h) * 100}%`,
                            }}
                          />
                        );
                      })}
                  </div>
                </div>
              ) : (
                <p className="p-6 text-sm text-slate-500">预览地址生成失败，请检查 Storage 桶是否为私有且有读取权限。</p>
              )}
            </div>
          </div>
          <p className="mt-1.5 flex items-center gap-2 px-1 text-[11px] text-slate-500">
            {isPdf ? (
              'PDF 暂不支持文本框高亮（文本坐标基于 300dpi 渲染页），可对照右侧原文核对。'
            ) : (
              <>
                <span className="inline-block h-2.5 w-2.5 rounded-sm border border-amber-400 bg-amber-200/40" />
                黄框 = 识别位置
                <span className="inline-block h-2.5 w-2.5 rounded-sm border-2 border-brand bg-blue-400/40" />
                蓝框 = 当前字段（会自动滚到视野）
              </>
            )}
          </p>
        </div>

        {/* 右：字段编辑 */}
        <div className="space-y-4">
          <section className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-700">
                关键字段（K1）<span className="ml-1 text-xs font-normal text-slate-400">错了会导致工序错，逐项看完再一并确认</span>
              </h2>
              {keyPending > 0 && (
                <button
                  onClick={() => confirmMany(keyRows, '关键字段')}
                  disabled={busy}
                  className="btn btn-sm shrink-0"
                  title="把本区已看过的字段一次性确认"
                >
                  一并确认（{keyPending}）
                </button>
              )}
            </div>
            {keyRows.length === 0 && <p className="text-xs text-slate-500">没有关键字段记录。</p>}
            {keyRows.length > 0 && (
              <div className="card divide-y divide-line overflow-hidden">
                {keyRows.map((row) => {
                  const st = STATUS_TAG[row.review_status] ?? STATUS_TAG.pending;
                  const tone = confTone(row.confidence);
                  const active = selected === row.id;
                  const empty = row.draft.value === '';
                  return (
                    <div
                      key={row.id}
                      id={`row-${row.id}`}
                      onClick={() => setSelected(row.id)}
                      className={`flex cursor-pointer items-center gap-2 px-3 py-2 transition ${
                        active ? 'bg-brand-soft/70' : 'hover:bg-slate-50'
                      }`}
                    >
                      <span className="w-[86px] shrink-0 truncate text-xs font-semibold" title={row.field_label ?? row.field_key}>
                        {row.field_label ?? row.field_key}
                      </span>
                      <span className="tag shrink-0 bg-rose-100 text-rose-700">K1</span>
                      <input
                        value={row.draft.value}
                        onChange={(e) => patchDraft(row.id, { value: e.target.value })}
                        placeholder="空 → 补填或标图上无此项"
                        className={`field !py-1 min-w-0 flex-1 ${empty ? 'border-rose-300 bg-rose-50/60' : ''}`}
                      />
                      <span className="flex w-12 shrink-0 flex-col items-end">
                        <span className={`text-[10px] tabular-nums ${tone.text}`}>
                          {row.confidence === null ? '—' : row.confidence.toFixed(2)}
                        </span>
                        {!row.bbox && <span className="text-[9px] text-amber-600">无框</span>}
                      </span>
                      <span className={`tag shrink-0 ${st.cls}`}>{st.text}</span>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          act(row, 'confirm');
                        }}
                        disabled={busy || row.review_status === 'confirmed' || row.draft.value === ''}
                        className="btn btn-sm shrink-0 border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                      >
                        确认
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          act(row, 'reject');
                        }}
                        disabled={busy || row.review_status === 'rejected'}
                        className="btn btn-sm shrink-0 text-slate-600"
                      >
                        图上无
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {dimRows.length > 0 && (
            <section className="space-y-2">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-700">
                  尺寸与公差<span className="ml-1 text-xs font-normal text-slate-400">带公差的已被标为 K1，逐条看；无公差的可整表采纳</span>
                </h2>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    onClick={() => setDimOnlyKey((v) => !v)}
                    className={`btn btn-sm ${dimOnlyKey ? 'border-brand text-brand' : 'btn-ghost'}`}
                    title="只显示带公差/配合的关键尺寸"
                  >
                    {dimOnlyKey ? '看全部尺寸' : `只看公差（${dimRows.filter((r) => r.is_key_field).length}）`}
                  </button>
                  {dimPending > 0 && (
                    <button
                      onClick={() => confirmMany(dimRows, '尺寸表')}
                      disabled={busy}
                      className="btn btn-sm"
                      title="普通尺寸整表一次采纳；K1 行请先逐条核对"
                    >
                      整表采纳（{dimPending}）
                    </button>
                  )}
                </div>
              </div>
              <div className="card overflow-hidden">
                {dimOnlyKey && dimRows.some((r) => !r.is_key_field) && (
                  <p className="border-b border-line bg-slate-50/70 px-3 py-1.5 text-[11px] text-slate-500">
                    已折叠 {dimRows.filter((r) => !r.is_key_field).length} 行普通尺寸（无公差）——点「整表采纳」一次确认，或点「看全部尺寸」展开逐条看
                  </p>
                )}
                <table className="tbl">
                  <thead>
                    <tr>
                      <th className="w-[30%]">图上原文</th>
                      <th className="w-[24%]">公称 / 单位</th>
                      <th className="w-[15%]">上偏差</th>
                      <th className="w-[15%]">下偏差</th>
                      <th className="w-[16%]">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(dimOnlyKey ? dimRows.filter((r) => r.is_key_field) : dimRows).map((row) => {
                      const st = STATUS_TAG[row.review_status] ?? STATUS_TAG.pending;
                      const tone = confTone(row.confidence);
                      const active = selected === row.id;
                      return (
                        <tr
                          key={row.id}
                          id={`row-${row.id}`}
                          onClick={() => setSelected(row.id)}
                          className={`cursor-pointer ${row.is_key_field ? 'bg-rose-50/50' : ''} ${active ? 'bg-brand-soft/70' : ''}`}
                        >
                          <td>
                            <div className="flex items-center gap-1.5">
                              {row.is_key_field && <span className="tag bg-rose-100 text-rose-700">公差 K1</span>}
                              <span className="text-xs text-slate-600">{row.raw_text ?? row.field_value ?? '—'}</span>
                            </div>
                            <div className="mt-1 flex items-center gap-1.5">
                              <span className={`tag ${(ROUTE_TAG[row.route] ?? ROUTE_TAG.manual).cls}`}>
                                {(ROUTE_TAG[row.route] ?? ROUTE_TAG.manual).text}
                              </span>
                              <span className="h-1 w-10 overflow-hidden rounded-full bg-slate-100">
                                <span className={`block h-full ${tone.bar}`} style={{ width: `${tone.pct}%` }} />
                              </span>
                              <span className={`text-[10px] tabular-nums ${tone.text}`}>
                                {row.confidence === null ? '—' : row.confidence.toFixed(2)}
                              </span>
                              <span className={`tag ${st.cls}`}>{st.text}</span>
                            </div>
                          </td>
                          <td>
                            <div className="flex items-center gap-1">
                              <input
                                value={row.draft.num}
                                onChange={(e) => patchDraft(row.id, { num: e.target.value })}
                                className="field min-w-[52px] flex-1 !px-1.5 !py-1 tabular-nums"
                              />
                              <input
                                value={row.draft.unit}
                                onChange={(e) => patchDraft(row.id, { unit: e.target.value })}
                                title="单位"
                                className="w-9 shrink-0 border-0 bg-transparent p-0 text-[11px] text-slate-500 outline-none"
                              />
                            </div>
                          </td>
                          <td>
                            <input
                              value={row.draft.up}
                              onChange={(e) => patchDraft(row.id, { up: e.target.value })}
                              className="field !px-1.5 !py-1 tabular-nums"
                            />
                          </td>
                          <td>
                            <input
                              value={row.draft.low}
                              onChange={(e) => patchDraft(row.id, { low: e.target.value })}
                              className="field !px-1.5 !py-1 tabular-nums"
                            />
                          </td>
                          <td>
                            <div className="flex flex-col gap-1">
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  act(row, 'confirm');
                                }}
                                disabled={busy || row.review_status === 'confirmed'}
                                className="btn btn-sm border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                              >
                                确认
                              </button>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  act(row, 'reject');
                                }}
                                disabled={busy || row.review_status === 'rejected'}
                                className="btn btn-sm text-slate-600"
                              >
                                图上无
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-700">其他字段</h2>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-slate-400">{otherRows.length} 项</span>
                {otherRows.some((r) => r.review_status === 'pending') && (
                  <button onClick={() => confirmMany(otherRows, '其他字段')} disabled={busy} className="btn btn-sm shrink-0">
                    整块采纳（{otherRows.filter((r) => r.review_status === 'pending').length}）
                  </button>
                )}
              </div>
            </div>
            {otherRows.map((row) =>
              shell(
                row,
                <>
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      value={row.draft.value}
                      onChange={(e) => patchDraft(row.id, { value: e.target.value })}
                      className="field"
                    />
                  </div>
                  <Meta row={row} onAct={act} busy={busy} />
                </>
              )
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function Meta({
  row,
  onAct,
  busy,
}: {
  row: Row;
  onAct: (row: Row, action: 'confirm' | 'reject') => void;
  busy: boolean;
}) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
      {row.raw_text && row.raw_text !== row.field_value && (
        <span className="text-slate-500">原文：{row.raw_text}</span>
      )}
      {row.review_note && <span className="text-amber-700">⚠ {row.review_note}</span>}
      <span className="ml-auto flex gap-1.5">
        <button
          onClick={(e) => {
            e.stopPropagation();
            onAct(row, 'confirm');
          }}
          disabled={busy || row.review_status === 'confirmed' || row.draft.value === ''}
          className="btn btn-sm border-emerald-300 text-emerald-700 hover:bg-emerald-50"
        >
          确认
        </button>
        <button
          onClick={(e) => {
            e.stopPropagation();
            onAct(row, 'reject');
          }}
          disabled={busy || row.review_status === 'rejected'}
          className="btn btn-sm text-slate-600"
        >
          图上无此项
        </button>
      </span>
    </div>
  );
}
