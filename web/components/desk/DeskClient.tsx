'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import {
  CaseLibrary,
  EvidenceDrawer,
  ParamCard,
  type CaseItem,
  type EvidenceRow,
  type ParamItem,
  type ParamReq,
} from '@/components/desk/DeskPanels';

export interface DeskDrawing {
  id: string;
  drawing_no: string | null;
  part_name: string | null;
  file_name: string;
  status: string;
  avg_confidence: number | null;
  uploaded_at: string;
}

export interface DeskLog {
  id: string;
  drawing_id: string | null;
  provider: string;
  model: string | null;
  task: string;
  latency_ms: number | null;
  status: string;
  error_message: string | null;
  created_at: string;
}

type Provider = {
  configured: boolean;
  provider: string;
  base: string;
  visionModel: string;
  textModel: string;
  keyHint: string | null;
};

type FieldRow = {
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

const STATUS: Record<string, { label: string; cls: string }> = {
  uploaded: { label: '已上传·待识别', cls: 'bg-slate-100 text-slate-600' },
  parsing: { label: '识别中', cls: 'bg-sky-50 text-sky-700' },
  parsed: { label: '已识别·待核对', cls: 'bg-indigo-50 text-indigo-700' },
  reviewing: { label: '核对中', cls: 'bg-amber-50 text-amber-700' },
  reviewed: { label: '已核对·待出卡', cls: 'bg-amber-50 text-amber-700' },
  card_generated: { label: '已出卡·待签审', cls: 'bg-violet-50 text-violet-700' },
  confirmed: { label: '已确认', cls: 'bg-emerald-50 text-emerald-700' },
  failed: { label: '识别失败', cls: 'bg-rose-50 text-rose-700' },
};

const STEPS = [
  { key: 'queue', no: '01', title: '收图登记', desc: '上传 / 去重 / 排队' },
  { key: 'extract', no: '02', title: '识别抽取', desc: '视觉直读 或 OCR+规则' },
  { key: 'review', no: '03', title: '逐条核对', desc: '采纳 / 修正 / 图上无此项' },
  { key: 'card', no: '04', title: '工序卡草稿', desc: '工序 · 设备 · 检验项' },
  { key: 'sign', no: '05', title: '签审', desc: '工程师 → 审核 → 批准' },
  { key: 'done', no: '06', title: '留痕与评测', desc: '轨迹 / 长表 / 指标' },
];

function rel(iso: string) {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟前`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} 小时前`;
  return new Date(iso).toLocaleDateString('zh-CN');
}

function pct(conf: number | null) {
  if (conf === null) return '—';
  return `${Math.round(conf * 100)}%`;
}

export default function DeskClient(props: {
  role: string;
  canUpload: boolean;
  stats: { key: string; label: string; value: number; tone: string }[];
  drawings: DeskDrawing[];
  logs: DeskLog[];
  fieldCounts: Record<string, { total: number; done: number }>;
  provider: Provider;
  params: ParamItem[];
  paramRequests: ParamReq[];
  cases: CaseItem[];
}) {
  const { drawings, logs, fieldCounts, provider } = props;
  const [step, setStep] = useState<string>('review');
  const [selected, setSelected] = useState<string | null>(drawings.find((d) => d.status === 'parsed' || d.status === 'reviewing')?.id ?? drawings[0]?.id ?? null);
  const [rows, setRows] = useState<FieldRow[] | null>(null);
  const [rowsError, setRowsError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [filter, setFilter] = useState('');
  const [evidence, setEvidence] = useState<EvidenceRow | null>(null);
  const [reqs, setReqs] = useState<ParamReq[]>(props.paramRequests);

  const filtered = useMemo(() => {
    const byStep: Record<string, string[]> = {
      queue: ['uploaded', 'failed'],
      extract: ['parsing'],
      review: ['parsed', 'reviewing'],
      card: ['reviewed'],
      sign: ['card_generated'],
      done: ['confirmed'],
    };
    const allow = byStep[step];
    return drawings.filter((d) => {
      if (allow && !allow.includes(d.status)) return false;
      if (!filter.trim()) return true;
      const q = filter.trim().toLowerCase();
      return `${d.drawing_no ?? ''} ${d.part_name ?? ''} ${d.file_name}`.toLowerCase().includes(q);
    });
  }, [drawings, step, filter]);

  const current = drawings.find((d) => d.id === selected) ?? null;

  useEffect(() => {
    if (!selected) {
      setRows(null);
      return;
    }
    let alive = true;
    setRows(null);
    setRowsError(null);
    fetch(`/api/drawings/${selected}/rows?format=json`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => {
        if (!alive) return;
        if (!j.ok) throw new Error(j.message ?? '读取字段失败');
        setRows(j.rows as FieldRow[]);
      })
      .catch((e) => alive && setRowsError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [selected]);

  async function runDoubao() {
    if (!current) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/drawings/${current.id}/extract`, { method: 'POST' });
      const j = await res.json();
      if (!j.ok) throw new Error([j.message, j.hint].filter(Boolean).join('｜'));
      setMsg({
        kind: 'ok',
        text: `豆包已抽取 ${j.fieldCount} 个字段（含 ${j.dimensionCount} 个尺寸），平均置信度 ${pct(j.avgConfidence)}，耗时 ${(j.latencyMs / 1000).toFixed(1)}s`,
      });
      const r2 = await fetch(`/api/drawings/${current.id}/rows?format=json`, { cache: 'no-store' });
      const j2 = await r2.json();
      if (j2.ok) setRows(j2.rows as FieldRow[]);
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const completeness = current
    ? (() => {
        const c = fieldCounts[current.id];
        if (!c || c.total === 0) return { total: 0, done: 0, pct: 0 };
        return { ...c, pct: Math.round((c.done / c.total) * 100) };
      })()
    : { total: 0, done: 0, pct: 0 };

  const myLogs = logs.filter((l) => !current || l.drawing_id === current.id).slice(0, 8);

  return (
    <div className="grid gap-4 lg:grid-cols-[210px_minmax(0,1fr)_290px]">
      {/* 左：主线 + 队列 */}
      <aside className="space-y-3">
        <div className="card">
          <div className="card-head">
            <h2 className="card-title">主线</h2>
          </div>
          <ol className="p-2">
            {STEPS.map((s) => {
              const active = step === s.key;
              const stat = props.stats.find((x) => x.key === s.key);
              return (
                <li key={s.no}>
                  <button
                    onClick={() => setStep(s.key)}
                    className={`mb-1 flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left transition ${
                      active ? 'bg-brand-soft text-brand' : 'hover:bg-slate-50'
                    }`}
                  >
                    <span className={`mono text-[10px] ${active ? 'text-brand' : 'text-slate-400'}`}>{s.no}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium">{s.title}</span>
                      <span className="block truncate text-[10px] text-slate-400">{s.desc}</span>
                    </span>
                    {stat && stat.value > 0 && (
                      <span className="rounded-full bg-white px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-slate-600 ring-1 ring-line">
                        {stat.value}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ol>
        </div>

        <div className="card">
          <div className="card-head">
            <h2 className="card-title">图纸队列</h2>
            <span className="text-[10px] text-slate-400">{filtered.length}</span>
          </div>
          <div className="px-3 pb-2 pt-1">
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="搜图号 / 名称"
              className="w-full rounded-md border border-line px-2 py-1.5 text-xs outline-none focus:border-brand"
            />
          </div>
          <ul className="max-h-[420px] divide-y divide-line overflow-auto">
            {filtered.map((d) => {
              const st = STATUS[d.status] ?? { label: d.status, cls: 'bg-slate-100 text-slate-600' };
              const c = fieldCounts[d.id];
              return (
                <li key={d.id}>
                  <button
                    onClick={() => setSelected(d.id)}
                    className={`w-full px-3 py-2 text-left transition ${selected === d.id ? 'bg-brand-soft/70' : 'hover:bg-slate-50'}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-medium">{d.drawing_no ?? d.file_name}</span>
                      <span className={`tag shrink-0 ${st.cls}`}>{st.label.split('·')[0]}</span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-[10px] text-slate-400">
                      <span className="truncate">{d.part_name ?? '—'}</span>
                      <span>{c ? `${c.done}/${c.total}` : '0/0'}</span>
                      <span>{rel(d.uploaded_at)}</span>
                    </div>
                  </button>
                </li>
              );
            })}
            {filtered.length === 0 && <li className="px-3 py-6 text-center text-xs text-slate-400">这一栏是空的</li>}
          </ul>
        </div>
      </aside>

      {/* 中：当前图纸 */}
      <section className="space-y-3">
        {!current && (
          <div className="card border-dashed p-10 text-center text-sm text-muted">
            还没有图纸。先上传一张，或在右侧看接入状态。
          </div>
        )}

        {current && (
          <>
            <div className="card">
              <div className="card-head flex-wrap gap-2">
                <div className="min-w-0">
                  <h2 className="card-title truncate">{current.drawing_no ?? current.file_name}</h2>
                  <p className="mt-0.5 truncate text-[11px] text-slate-400">
                    {current.part_name ?? '未识别零件名'} · {current.file_name} · 上传 {rel(current.uploaded_at)}
                  </p>
                </div>
                <span className={`tag ${(STATUS[current.status] ?? { cls: 'bg-slate-100 text-slate-600' }).cls}`}>
                  {(STATUS[current.status] ?? { label: current.status }).label}
                </span>
              </div>
              <div className="card-body grid gap-4 sm:grid-cols-[1fr_auto]">
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg bg-slate-50 px-2 py-2">
                    <div className="text-[10px] text-slate-400">平均置信度</div>
                    <div className="mt-0.5 text-lg font-semibold tabular-nums">{pct(current.avg_confidence)}</div>
                  </div>
                  <div className="rounded-lg bg-slate-50 px-2 py-2">
                    <div className="text-[10px] text-slate-400">核对进度</div>
                    <div className="mt-0.5 text-lg font-semibold tabular-nums">
                      {completeness.done}/{completeness.total}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-50 px-2 py-2">
                    <div className="text-[10px] text-slate-400">完成度</div>
                    <div className="mt-0.5 text-lg font-semibold tabular-nums">{completeness.pct}%</div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                  <button
                    onClick={runDoubao}
                    disabled={busy || !provider.configured}
                    title={provider.configured ? `整图交给 ${provider.provider} 重抽` : `缺少 ${provider.provider} 的 key，先配置`}
                    className="btn btn-primary btn-sm disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {busy ? '视觉识别中…' : `用 ${provider.provider} 重抽`}
                  </button>
                  <Link href={`/drawings/${current.id}/review`} className="btn btn-sm">
                    逐条核对 →
                  </Link>
                  <Link href={`/drawings/${current.id}/card`} className="btn btn-sm">
                    工序卡 →
                  </Link>
                  <a href={`/api/drawings/${current.id}/rows?format=csv`} className="btn btn-sm">
                    导出长表
                  </a>
                </div>
              </div>
              {msg && (
                <div
                  className={`mx-4 mb-4 rounded-lg px-3 py-2 text-xs ${
                    msg.kind === 'ok' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                  }`}
                >
                  {msg.text}
                </div>
              )}
            </div>

            <div className="card overflow-hidden">
              <div className="card-head">
                <h2 className="card-title">抽取结果（长表）</h2>
                <span className="text-[10px] text-slate-400">
                  {rows ? `${rows.length} 行` : rowsError ? '读取失败' : '加载中…'} · 点任一行看图上位置与依据
                </span>
              </div>
              {rowsError && <div className="card-body text-xs text-rose-600">{rowsError}</div>}
              {rows && (
                <div className="max-h-[430px] overflow-auto">
                  <table className="w-full border-collapse text-xs">
                    <thead className="sticky top-0 bg-white">
                      <tr className="border-b border-line text-left text-[10px] uppercase tracking-wider text-slate-400">
                        <th className="px-3 py-2">字段</th>
                        <th className="px-3 py-2">值</th>
                        <th className="px-3 py-2">公差</th>
                        <th className="px-3 py-2">置信</th>
                        <th className="px-3 py-2">状态</th>
                        <th className="px-3 py-2">原文</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {rows.map((r, i) => (
                        <tr
                          key={`${r.字段键}-${i}`}
                          onClick={() => setEvidence(r as EvidenceRow)}
                          title="点开看图上的位置与判定依据"
                          className="cursor-pointer hover:bg-brand-soft/60"
                        >
                          <td className="whitespace-nowrap px-3 py-1.5 font-medium">
                            <span className="mr-1 text-[9px] text-slate-300">▸</span>
                            {r.字段}
                          </td>
                          <td className="px-3 py-1.5">{r.值 || <span className="text-slate-300">未抽到</span>}</td>
                          <td className="whitespace-nowrap px-3 py-1.5 tabular-nums text-slate-500">
                            {r.上偏差 !== '' || r.下偏差 !== '' ? `${r.上偏差}/${r.下偏差}` : '—'}
                          </td>
                          <td className="px-3 py-1.5 tabular-nums text-slate-500">
                            {typeof r.置信度 === 'number' ? `${Math.round(Number(r.置信度) * 100)}%` : '—'}
                          </td>
                          <td className="whitespace-nowrap px-3 py-1.5">
                            <span className="tag bg-slate-100 text-slate-600">{r.人工状态 || '待核对'}</span>
                          </td>
                          <td className="max-w-[180px] truncate px-3 py-1.5 text-slate-400" title={r.原文}>
                            {r.原文 || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}

        <CaseLibrary cases={props.cases} />
      </section>

      {/* 右：引擎 / 边界 / 轨迹 */}
      <aside className="space-y-3">
        <div className={`card ${provider.configured ? 'border-emerald-200' : 'border-amber-200 bg-amber-50/40'}`}>
          <div className="card-body space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">AI 引擎</span>
              <span className={`tag ${provider.configured ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                {provider.configured ? '已接入' : '未配置'}
              </span>
            </div>
            <div className="text-sm font-medium">{provider.provider}</div>
            <div className="space-y-1 text-[11px] leading-relaxed text-slate-500">
              <div className="truncate">视觉模型：<span className="mono">{provider.visionModel}</span></div>
              <div className="truncate">接口：<span className="mono">{provider.base}</span></div>
              <div>{provider.configured ? `Key：${provider.keyHint}` : '缺 API Key（web/.env.local）'}</div>
            </div>
            {!provider.configured && (
              <p className="rounded-md bg-white/80 p-2 text-[11px] leading-relaxed text-amber-700">
                没 key 时按钮置灰，不会偷偷改走别的模型。视觉通道默认 DeepSeek 多模态，可用
                <span className="mono"> AI_VISION_PROVIDER=ark </span> 切回方舟。
              </p>
            )}
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <h2 className="card-title">边界</h2>
          </div>
          <div className="card-body space-y-2 text-[11px] leading-relaxed text-slate-600">
            <p className="rounded-md bg-amber-50 px-2 py-1.5 text-amber-800">
              AI 出的是草稿；签审只认登录的人，AI 不代签。
            </p>
            <p>视觉模型读图 → 字段行 → 人工逐条确认 → 才允许出卡。跳过核对直接出卡，在流程上被卡住。</p>
            <p>所有 AI 调用都写 <span className="mono">ai_logs</span>（模型 / 耗时 / token / 失败原因），可回放。</p>
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <h2 className="card-title">评测基线</h2>
          </div>
          <div className="card-body space-y-1.5 text-[11px] text-slate-600">
            <div className="flex justify-between"><span>主集 A（100 张）</span><span className="font-semibold tabular-nums">95.7%</span></div>
            <div className="flex justify-between"><span>版式 B（15 张）</span><span className="font-semibold tabular-nums">93.0%</span></div>
            <div className="flex justify-between"><span>版式 C（15 张）</span><span className="font-semibold tabular-nums">85.8%</span></div>
            <div className="flex justify-between border-t border-line pt-1.5"><span>换版式合计</span><span className="font-semibold tabular-nums">89.4%</span></div>
            <p className="pt-1 text-[10px] leading-relaxed text-slate-400">
              OCR+规则基线。豆包接入后用同一把尺子（batch_eval.py，provider=csv）复测，才有可比性。
            </p>
          </div>
        </div>

        <ParamCard params={props.params} requests={reqs} onSubmitted={(r) => setReqs((prev) => [r, ...prev])} />

        <div className="card">
          <div className="card-head">
            <h2 className="card-title">调用轨迹</h2>
            <span className="text-[10px] text-slate-400">{myLogs.length}</span>
          </div>
          <ul className="divide-y divide-line">
            {myLogs.map((l) => (
              <li key={l.id} className="px-3 py-2">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="truncate font-medium">
                    {l.provider} · {l.task}
                  </span>
                  <span className={l.status === 'success' ? 'text-emerald-600' : 'text-rose-600'}>{l.status}</span>
                </div>
                <div className="mt-0.5 truncate text-[10px] text-slate-400">
                  {l.model ?? '—'} · {l.latency_ms ? `${(l.latency_ms / 1000).toFixed(1)}s` : '—'} · {rel(l.created_at)}
                </div>
                {l.error_message && <div className="mt-0.5 line-clamp-2 text-[10px] text-rose-500">{l.error_message}</div>}
              </li>
            ))}
            {myLogs.length === 0 && <li className="px-3 py-5 text-center text-[11px] text-slate-400">还没有调用记录</li>}
          </ul>
        </div>
      </aside>

      <EvidenceDrawer
        row={evidence}
        drawingId={current?.id ?? null}
        drawingName={current ? `${current.drawing_no ?? current.file_name}${current.part_name ? ` · ${current.part_name}` : ''}` : ''}
        onClose={() => setEvidence(null)}
      />
    </div>
  );
}
