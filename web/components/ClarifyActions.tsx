'use client';

import { useState } from 'react';

/** 澄清清单的复制/打印动作；内容由服务端生成，保证与页面一致 */
export default function ClarifyActions({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      <button
        type="button"
        onClick={copy}
        className="rounded bg-brand px-3 py-1.5 text-xs font-medium text-white"
      >
        {copied ? '已复制' : '复制全部'}
      </button>
      <button
        type="button"
        onClick={() => window.print()}
        className="rounded border border-line px-3 py-1.5 text-xs font-medium hover:bg-slate-50"
      >
        打印 / 另存 PDF
      </button>
    </div>
  );
}
