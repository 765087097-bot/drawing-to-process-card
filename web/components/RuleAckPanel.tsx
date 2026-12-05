'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

/**
 * “无法判定”人工确认面板。
 *
 * 设计取舍：SKIP 往往一次有 8–12 项，逐项写理由会让工艺员直接放弃。
 * 因此提供批量勾选 + 一个理由，但理由会逐条写入每条规则，
 * 且必须写清依据；服务端只接受当前仍为 SKIP 的规则项。
 *
 * 两个降低摩擦但不降低留痕质量的做法：
 * 1) 「按勾选项生成理由」——把规则的 detail 拼成一句具体的话，工艺员在上面改，比面对空白框强；
 * 2) 按图号在 localStorage 记住上次理由——同一张图的改版卡常常是同一批 SKIP 项。
 *    只存在本地，不写数据库、不加迁移。
 */

const REASON_KEY = (drawingNo: string) => `rule-ack-reason:${drawingNo}`;

export interface SkipItem {
  code: string;
  name: string;
  detail: string;
  hint: string;
  ack: { actor: string; reason: string; ackedAt: string } | null;
}

export default function RuleAckPanel({
  cardId,
  drawingNo,
  skips,
  actorDefault,
}: {
  cardId: string;
  drawingNo?: string | null;
  skips: SkipItem[];
  actorDefault: string;
}) {
  const router = useRouter();
  const unacked = skips.filter((s) => !s.ack);
  const [selected, setSelected] = useState<string[]>(unacked.map((s) => s.code));
  const [actor, setActor] = useState(actorDefault);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [recalled, setRecalled] = useState<string | null>(null);

  // 同一图号上次写过的理由，进页面就带出来，省掉重复输入
  useEffect(() => {
    if (!drawingNo) return;
    try {
      const last = window.localStorage.getItem(REASON_KEY(drawingNo));
      if (last) {
        setReason((cur) => (cur ? cur : last));
        setRecalled(last);
      }
    } catch {
      // 隐私模式下 localStorage 可能不可用，忽略即可
    }
  }, [drawingNo]);

  function toggle(code: string) {
    setSelected((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]
    );
  }

  /** 把勾选项的 detail 压成一句可读的依据，工艺员再改。 */
  function composeReason() {
    const picked = skips.filter((s) => selected.includes(s.code));
    if (picked.length === 0) return;
    const parts = picked.map((s) => {
      const short = s.detail.replace(/[；。].*$/, '').trim();
      return `${s.code}${short ? `（${short}）` : ''}`;
    });
    const text =
      `已逐项核对图面：${parts.join('、')}。` +
      `上述项系统无对应数据源，按现行图纸视图与客户邮件确认，接受按此出卡。`;
    setReason(text);
    setRecalled(null);
  }

  async function submit() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/cards/${cardId}/rule-acks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ codes: selected, actor, reason }),
      });
      const j = await res.json();
      if (!res.ok || !j.ok) throw new Error(j.hint ? `${j.message}（${j.hint}）` : j.message);
      if (drawingNo) {
        try {
          window.localStorage.setItem(REASON_KEY(drawingNo), reason.trim());
        } catch {
          // 存不下不影响本次确认结果
        }
      }
      setReason('');
      setRecalled(null);
      setNotice(
        j.pending?.length
          ? `已确认 ${selected.length} 项；还有 ${j.pending.length} 项未确认：${j.pending.join('、')}`
          : '全部“无法判定”项已确认'
      );
      setSelected([]);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (skips.length === 0) return null;

  return (
    <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-amber-900">
          “无法判定”需人工确认（{unacked.length}/{skips.length} 项待确认）
        </p>
        {unacked.length > 0 && (
          <button
            type="button"
            onClick={() => setSelected(unacked.map((s) => s.code))}
            className="text-xs text-amber-800 underline underline-offset-2"
          >
            全选未确认项
          </button>
        )}
      </div>
      <p className="mt-1 text-xs text-amber-900">
        这些项不是“通过”，而是系统缺少数据源（PDM 版本、GD&amp;T、孔系、DPI 等）。
        未全部确认前不能提交审核；规则重跑后依据变化的项需重新确认。
      </p>

      <ul className="mt-2 space-y-1">
        {skips.map((s) => (
          <li key={s.code} className="rounded border border-amber-200 bg-white px-2 py-1.5 text-xs">
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={selected.includes(s.code)}
                onChange={() => toggle(s.code)}
                className="mt-0.5"
              />
              <span className="min-w-0 flex-1">
                <span className="font-mono text-slate-400">{s.code}</span>{' '}
                <span className="font-medium text-slate-700">{s.name}</span>
                <span className="block text-slate-600">{s.detail}</span>
                <span className="block text-slate-400">建议核对：{s.hint}</span>
                {s.ack && (
                  <span className="mt-1 block rounded bg-emerald-50 px-2 py-1 text-emerald-800">
                    已确认 · {s.ack.actor} · {new Date(s.ack.ackedAt).toLocaleString('zh-CN')} · {s.ack.reason}
                  </span>
                )}
              </span>
            </label>
          </li>
        ))}
      </ul>

      <div className="mt-2 grid gap-2 sm:grid-cols-[180px_1fr]">
        <label className="text-xs text-amber-900">
          确认人
          <input
            value={actor}
            onChange={(e) => setActor(e.target.value)}
            className="mt-1 w-full rounded border border-line px-2 py-1 text-sm"
            placeholder="工号/姓名"
          />
        </label>
        <label className="text-xs text-amber-900">
          <span className="flex flex-wrap items-center justify-between gap-1">
            <span>确认理由（至少 4 个字，会逐条记录）</span>
            <button
              type="button"
              onClick={composeReason}
              disabled={selected.length === 0}
              className="rounded border border-amber-300 bg-white px-1.5 py-0.5 text-[11px] text-amber-800 disabled:opacity-40"
            >
              按勾选项生成理由
            </button>
          </span>
          <textarea
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              setRecalled(null);
            }}
            rows={2}
            className="mt-1 w-full rounded border border-line px-2 py-1 text-sm"
            placeholder="例：图上无孔系标注，已按主视图人工核对；版本号以客户最新邮件为准"
          />
          {recalled && (
            <span className="mt-1 block text-[11px] text-amber-700">
              已带入{drawingNo ? `图号 ${drawingNo} ` : ''}上次的确认理由，确认前请按本版图纸改一遍。
            </span>
          )}
        </label>
      </div>

      {error && (
        <p className="mt-2 rounded border border-rose-200 bg-rose-50 px-2 py-1.5 text-xs text-rose-800">
          {error}
        </p>
      )}
      {notice && (
        <p className="mt-2 rounded border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-xs text-emerald-800">
          {notice}
        </p>
      )}

      <button
        type="button"
        onClick={submit}
        disabled={busy || selected.length === 0 || reason.trim().length < 4 || !actor.trim()}
        className="mt-2 rounded bg-amber-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
      >
        {busy ? '确认中…' : `确认选中的 ${selected.length} 项`}
      </button>
    </div>
  );
}
