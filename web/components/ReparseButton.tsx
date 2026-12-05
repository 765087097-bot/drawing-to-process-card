'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

/** 还没识别/识别失败的图纸，在核对页里直接重跑，避免让人回到接口文档 */
export default function ReparseButton({ id, label = '开始识别' }: { id: string; label?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(`/api/drawings/${id}/parse`, { method: 'POST' });
      const j = await r.json();
      if (j.queued) {
        // 线上没有 OCR 服务：任务进队列，等本机 worker 取走
        setMsg(j.message ?? '识别任务已排队，本机工作站处理完刷新即可');
        router.refresh();
        return;
      }
      if (!r.ok || !j.ok) throw new Error(j.message ?? `识别失败（HTTP ${r.status}）`);
      router.refresh();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <button
        onClick={run}
        disabled={busy}
        className="rounded bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-40"
      >
        {busy ? '识别中…（约 20 秒）' : label}
      </button>
      {msg && <p className="text-sm text-rose-600">{msg}</p>}
    </div>
  );
}
