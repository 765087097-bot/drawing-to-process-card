'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

interface Report {
  ok?: boolean;
  message?: string;
  blocked?: number;
  warned?: number;
  passed?: number;
  skipped?: number;
}

/** 重新跑 R01–R20 规则校验（生成时会自动跑一次，这里用于改完字段/工序后复检） */
export default function ValidateButton({ cardId, label = '运行规则校验' }: { cardId: string; label?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Report | null>(null);

  async function run() {
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch(`/api/cards/${cardId}/validate`, { method: 'POST' });
      const j = (await res.json()) as Report;
      setResult(j);
      if (j.ok) router.refresh();
    } catch (e) {
      setResult({ ok: false, message: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        onClick={run}
        disabled={busy}
        className="rounded border border-line bg-white px-3 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50"
      >
        {busy ? '校验中…' : label}
      </button>
      {result && !result.ok && <span className="text-xs text-rose-700">校验失败：{result.message}</span>}
      {result?.ok && (
        <span className="text-xs text-slate-600">
          阻断 {result.blocked} · 提醒 {result.warned} · 通过 {result.passed} · 无法判定 {result.skipped}
        </span>
      )}
    </div>
  );
}
