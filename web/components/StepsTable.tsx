'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

/**
 * 工序表 + 工艺员逐条确认/编辑。
 * 为什么编辑放这里：规则阻断经常是“表面处理缺膜厚检验项”这类可修复项，
 * 没有编辑入口就只能重新生成，而重新生成会丢掉人工已确认的内容。
 */

interface Step {
  id: string;
  seq: number;
  step_no: string;
  step_name: string;
  step_content: string | null;
  equipment: string | null;
  fixture: string | null;
  tool: string | null;
  gauge: string | null;
  spindle_rpm: number | null;
  feed_rate: number | null;
  cut_depth: number | null;
  cooling: string | null;
  unit_time_min: number | null;
  setup_time_min: number | null;
  inspection_item: string | null;
  inspection_method: string | null;
  first_article: boolean | null;
  patrol_freq: string | null;
  basis_type: string;
  basis: string | null;
  needs_confirm: boolean;
  step_status: string;
}

const BASIS_TAG: Record<string, { text: string; cls: string }> = {
  history: { text: '历史卡', cls: 'bg-emerald-50 text-emerald-700' },
  field: { text: '图纸字段', cls: 'bg-blue-50 text-blue-700' },
  rule: { text: '规则', cls: 'bg-violet-50 text-violet-700' },
  manual: { text: '人工', cls: 'bg-slate-100 text-slate-600' },
  none: { text: '无依据', cls: 'bg-rose-50 text-rose-700' },
};

const STEP_STATUS: Record<string, { text: string; cls: string }> = {
  confirmed: { text: '已确认', cls: 'bg-emerald-50 text-emerald-700' },
  modified: { text: '已修改', cls: 'bg-blue-50 text-blue-700' },
  draft: { text: '未确认', cls: 'bg-rose-50 text-rose-700' },
};

function show(v: unknown): string {
  return v === null || v === undefined || v === '' ? '—' : String(v);
}

type FormState = Record<string, string>;

function toForm(s: Step): FormState {
  return {
    step_content: s.step_content ?? '',
    equipment: s.equipment ?? '',
    fixture: s.fixture ?? '',
    tool: s.tool ?? '',
    gauge: s.gauge ?? '',
    spindle_rpm: s.spindle_rpm === null ? '' : String(s.spindle_rpm),
    feed_rate: s.feed_rate === null ? '' : String(s.feed_rate),
    cut_depth: s.cut_depth === null ? '' : String(s.cut_depth),
    cooling: s.cooling ?? '',
    unit_time_min: s.unit_time_min === null ? '' : String(s.unit_time_min),
    setup_time_min: s.setup_time_min === null ? '' : String(s.setup_time_min),
    inspection_item: s.inspection_item ?? '',
    inspection_method: s.inspection_method ?? '',
    first_article: s.first_article === null ? '' : s.first_article ? 'true' : 'false',
    patrol_freq: s.patrol_freq ?? '',
  };
}

export default function StepsTable({
  cardId,
  steps,
  editable,
  refs,
}: {
  cardId: string;
  steps: Step[];
  editable: boolean;
  /** 灰字参考值：由 time-model 离线算出的下限，只读、不落库 */
  refs?: Record<string, { min: number | null; label: string; note: string }>;
}) {
  const router = useRouter();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function startEdit(s: Step) {
    setEditingId(s.id);
    setForm(toForm(s));
    setError(null);
  }

  function set(key: string, value: string) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  async function save(s: Step) {
    setBusy(s.id);
    setError(null);
    try {
      const res = await fetch(`/api/cards/${cardId}/steps/${s.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const j = await res.json();
      if (!res.ok || !j.ok) throw new Error(j.message ?? `保存失败（HTTP ${res.status}）`);
      setEditingId(null);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function setStatus(s: Step, stepStatus: 'confirmed' | 'draft') {
    setBusy(s.id);
    setError(null);
    try {
      const res = await fetch(`/api/cards/${cardId}/steps/${s.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ step_status: stepStatus }),
      });
      const j = await res.json();
      if (!res.ok || !j.ok) throw new Error(j.message ?? `操作失败（HTTP ${res.status}）`);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-2">
      {error && (
        <p className="rounded border border-rose-200 bg-rose-50 px-2 py-1.5 text-xs text-rose-800">{error}</p>
      )}
      <div className="overflow-x-auto rounded-lg border border-line bg-white">
        <table className="tbl">
          <thead>
            <tr>
              <th className="w-16">工序号</th>
              <th className="w-48">工序名称 / 内容</th>
              <th className="w-40">设备 / 夹具 / 刀具 / 量具</th>
              <th className="w-28">参数</th>
              <th className="w-28">工时</th>
              <th className="w-40">检验</th>
              <th className="w-56">依据</th>
              <th className="w-28">确认</th>
            </tr>
          </thead>
          <tbody>
            {steps.map((s) => {
              const tag = BASIS_TAG[s.basis_type] ?? BASIS_TAG.none;
              const st = STEP_STATUS[s.step_status] ?? STEP_STATUS.draft;
              if (editingId === s.id) {
                return (
                  <tr key={s.id} className="bg-blue-50/40">
                    <td className="font-mono align-top">{s.step_no}</td>
                    <td colSpan={7} className="text-xs">
                      <div className="grid gap-2 sm:grid-cols-2">
                        <label className="sm:col-span-2">
                          工序内容
                          <textarea
                            value={form.step_content}
                            onChange={(e) => set('step_content', e.target.value)}
                            rows={2}
                            className="mt-1 w-full rounded border border-line px-2 py-1"
                          />
                        </label>
                        <label>
                          设备
                          <input
                            value={form.equipment}
                            onChange={(e) => set('equipment', e.target.value)}
                            className="mt-1 w-full rounded border border-line px-2 py-1"
                          />
                        </label>
                        <label>
                          夹具
                          <input
                            value={form.fixture}
                            onChange={(e) => set('fixture', e.target.value)}
                            className="mt-1 w-full rounded border border-line px-2 py-1"
                          />
                        </label>
                        <label>
                          刀具
                          <input
                            value={form.tool}
                            onChange={(e) => set('tool', e.target.value)}
                            className="mt-1 w-full rounded border border-line px-2 py-1"
                          />
                        </label>
                        <label>
                          量具
                          <input
                            value={form.gauge}
                            onChange={(e) => set('gauge', e.target.value)}
                            className="mt-1 w-full rounded border border-line px-2 py-1"
                          />
                        </label>
                        <label>
                          转速 rpm
                          <input
                            value={form.spindle_rpm}
                            onChange={(e) => set('spindle_rpm', e.target.value)}
                            className="mt-1 w-full rounded border border-line px-2 py-1"
                          />
                        </label>
                        <label>
                          进给 mm/r
                          <input
                            value={form.feed_rate}
                            onChange={(e) => set('feed_rate', e.target.value)}
                            className="mt-1 w-full rounded border border-line px-2 py-1"
                          />
                        </label>
                        <label>
                          切深 mm
                          <input
                            value={form.cut_depth}
                            onChange={(e) => set('cut_depth', e.target.value)}
                            className="mt-1 w-full rounded border border-line px-2 py-1"
                          />
                        </label>
                        <label>
                          冷却
                          <input
                            value={form.cooling}
                            onChange={(e) => set('cooling', e.target.value)}
                            className="mt-1 w-full rounded border border-line px-2 py-1"
                          />
                        </label>
                        <label>
                          单件工时 min
                          <input
                            value={form.unit_time_min}
                            onChange={(e) => set('unit_time_min', e.target.value)}
                            className="mt-1 w-full rounded border border-line px-2 py-1"
                          />
                        </label>
                        <label>
                          准备工时 min
                          <input
                            value={form.setup_time_min}
                            onChange={(e) => set('setup_time_min', e.target.value)}
                            className="mt-1 w-full rounded border border-line px-2 py-1"
                          />
                        </label>
                        <label className="sm:col-span-2">
                          检验项
                          <input
                            value={form.inspection_item}
                            onChange={(e) => set('inspection_item', e.target.value)}
                            className="mt-1 w-full rounded border border-line px-2 py-1"
                          />
                        </label>
                        <label>
                          检验方法
                          <input
                            value={form.inspection_method}
                            onChange={(e) => set('inspection_method', e.target.value)}
                            className="mt-1 w-full rounded border border-line px-2 py-1"
                          />
                        </label>
                        <label>
                          首件检验
                          <select
                            value={form.first_article}
                            onChange={(e) => set('first_article', e.target.value)}
                            className="mt-1 w-full rounded border border-line px-2 py-1"
                          >
                            <option value="">—</option>
                            <option value="true">是</option>
                            <option value="false">否</option>
                          </select>
                        </label>
                        <label>
                          巡检频次
                          <input
                            value={form.patrol_freq}
                            onChange={(e) => set('patrol_freq', e.target.value)}
                            className="mt-1 w-full rounded border border-line px-2 py-1"
                          />
                        </label>
                      </div>
                      <p className="mt-2 text-slate-500">
                        保存后本工序标记为“已修改”，旧规则结论作废并自动重跑；确认无误后点“确认”。
                      </p>
                      <div className="mt-2 flex gap-2">
                        <button
                          onClick={() => save(s)}
                          disabled={busy === s.id}
                          className="rounded bg-brand px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                        >
                          {busy === s.id ? '保存中…' : '保存'}
                        </button>
                        <button
                          onClick={() => setEditingId(null)}
                          className="rounded border border-line px-3 py-1.5 text-xs"
                        >
                          取消
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              }
              return (
                <tr key={s.id} className={s.needs_confirm ? 'bg-rose-50/40' : undefined}>
                  <td className="font-mono">{s.step_no}</td>
                  <td>
                    <div className="font-medium">{s.step_name}</div>
                    {s.step_content && <div className="mt-1 text-xs text-slate-600">{s.step_content}</div>}
                  </td>
                  <td className="text-xs">
                    <div>设备：{show(s.equipment)}</div>
                    <div>夹具：{show(s.fixture)}</div>
                    <div>刀具：{show(s.tool)}</div>
                    <div>量具：{show(s.gauge)}</div>
                  </td>
                  <td className="text-xs">
                    <div>转速：{show(s.spindle_rpm)} rpm</div>
                    <div>进给：{show(s.feed_rate)} mm/r</div>
                    <div>切深：{show(s.cut_depth)} mm</div>
                    <div>冷却：{show(s.cooling)}</div>
                  </td>
                  <td className="text-xs">
                    <div>单件：{show(s.unit_time_min)} min</div>
                    <div>准备：{show(s.setup_time_min)} min</div>
                    {refs?.[s.id] && (
                      <div className="mt-1 border-t border-dashed border-line pt-1 text-[11px] text-slate-400">
                        {refs[s.id].min === null ? (
                          <span title={refs[s.id].note}>参考：{refs[s.id].note}</span>
                        ) : (
                          <span title={refs[s.id].note}>
                            参考 {refs[s.id].min} min·{refs[s.id].label}
                          </span>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="text-xs">
                    <div>{show(s.inspection_item)}</div>
                    <div>{s.inspection_method ?? ''}</div>
                    <div>
                      首件：{s.first_article === null ? '—' : s.first_article ? '是' : '否'}
                    </div>
                    <div>巡检：{show(s.patrol_freq)}</div>
                  </td>
                  <td>
                    <span className={`tag ${tag.cls}`}>{tag.text}</span>
                    <p className="mt-1 text-xs text-slate-600">{s.basis ?? '—'}</p>
                    {s.needs_confirm && (
                      <p className="mt-1 text-xs font-medium text-rose-600">必须由工艺员确认</p>
                    )}
                  </td>
                  <td className="text-xs">
                    <span className={`tag ${st.cls}`}>{st.text}</span>
                    {editable && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        <button
                          onClick={() => startEdit(s)}
                          disabled={busy === s.id}
                          className="rounded border border-line px-2 py-0.5 hover:bg-slate-50 disabled:opacity-50"
                        >
                          编辑
                        </button>
                        {s.step_status === 'confirmed' ? (
                          <button
                            onClick={() => setStatus(s, 'draft')}
                            disabled={busy === s.id}
                            className="rounded border border-line px-2 py-0.5 text-slate-500 hover:bg-slate-50 disabled:opacity-50"
                          >
                            撤回
                          </button>
                        ) : (
                          <button
                            onClick={() => setStatus(s, 'confirmed')}
                            disabled={busy === s.id}
                            className="rounded bg-brand px-2 py-0.5 text-white disabled:opacity-50"
                          >
                            确认
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
