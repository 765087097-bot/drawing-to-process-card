'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

interface GenResult {
  ok?: boolean;
  message?: string;
  hint?: string;
  cardNo?: string;
  stepCount?: number;
  needsConfirm?: number;
  basis?: { history: number; field: number; none: number };
  equipment?: { total: number; assigned: number; available: number };
  retrieval?: { method: string; note: string; count: number };
  issues?: string[];
  warnings?: string[];
  usage?: { prompt_tokens: number; completion_tokens: number };
}

/**
 * 触发 AI 生成工序卡草稿。
 * 生成成功不自动刷新：先把"待确认工序数、被清空的参数、检索方式"给工艺员看一眼，
 * 再点"打开草稿"，避免这些提示一闪而过。
 */
export default function GenerateButton({ drawingId, label = '生成工序卡草稿' }: { drawingId: string; label?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<GenResult | null>(null);

  async function run() {
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch(`/api/drawings/${drawingId}/generate`, { method: 'POST' });
      const j = (await res.json()) as GenResult;
      if (!res.ok || !j.ok) {
        setResult({ ok: false, message: j.message ?? `HTTP ${res.status}`, hint: j.hint });
      } else {
        setResult(j);
      }
    } catch (e) {
      setResult({ ok: false, message: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <button
        onClick={run}
        disabled={busy}
        className="rounded bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
      >
        {busy ? '正在生成（约 10–40 秒）…' : label}
      </button>

      {result && !result.ok && (
        <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
          <p className="font-medium">生成失败</p>
          <p className="mt-1">{result.message}</p>
          {result.hint && <p className="mt-1 text-xs">{result.hint}</p>}
        </div>
      )}

      {result?.ok && (
        <div className="space-y-2 rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          <p className="font-medium">
            已生成草稿 {result.cardNo}：{result.stepCount} 道工序，其中 {result.needsConfirm} 道待工艺员确认
          </p>
          <p className="text-xs">
            依据：历史卡 {result.basis?.history ?? 0} 道 · 图纸字段 {result.basis?.field ?? 0} 道 · 无依据{' '}
            {result.basis?.none ?? 0} 道；设备已指定 {result.equipment?.assigned ?? 0}/
            {result.equipment?.total ?? 0} 道
          </p>
          <p className="text-xs">检索方式：{result.retrieval?.note}</p>
          {result.warnings && result.warnings.length > 0 && (
            <ul className="list-disc space-y-1 pl-5 text-xs">
              {result.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
          {result.issues && result.issues.length > 0 && (
            <details className="text-xs">
              <summary className="cursor-pointer">被降级/修正的 {result.issues.length} 处（点开看明细）</summary>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {result.issues.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </details>
          )}
          <button
            onClick={() => router.refresh()}
            className="rounded border border-emerald-300 bg-white px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100"
          >
            打开草稿 →
          </button>
        </div>
      )}
    </div>
  );
}
