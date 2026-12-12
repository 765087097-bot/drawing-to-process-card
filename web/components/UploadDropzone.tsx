'use client';

import Link from 'next/link';
import { useCallback, useRef, useState } from 'react';

type Result = {
  file: string;
  ok: boolean;
  duplicate?: boolean;
  id?: string;
  message: string;
  hint?: string;
};

const ACCEPT = '.pdf,.png,.jpg,.jpeg,.tif,.tiff,.webp';

export default function UploadDropzone() {
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Result[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const send = useCallback(async (files: File[]) => {
    if (!files.length) return;
    setBusy(true);
    for (const f of files) {
      const fd = new FormData();
      fd.append('file', f);
      try {
        const res = await fetch('/api/upload', { method: 'POST', body: fd });
        const json = await res.json();
        setResults((prev) => [
          {
            file: f.name,
            ok: !!json.ok,
            duplicate: !!json.duplicate,
            id: json.id,
            message: json.message ?? (res.ok ? '完成' : `HTTP ${res.status}`),
            hint: json.hint,
          },
          ...prev,
        ]);
      } catch (e) {
        setResults((prev) => [
          { file: f.name, ok: false, message: `网络错误：${(e as Error).message}` },
          ...prev,
        ]);
      }
    }
    setBusy(false);
  }, []);

  return (
    <div className="space-y-4">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          void send(Array.from(e.dataTransfer.files));
        }}
        onClick={() => inputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') inputRef.current?.click();
        }}
        className={[
          'group relative cursor-pointer overflow-hidden rounded-xl2 border-2 border-dashed px-6 py-9 text-center transition',
          dragOver
            ? 'border-brand bg-brand-soft shadow-pop'
            : 'border-line bg-white hover:border-brand/40 hover:bg-slate-50/60',
        ].join(' ')}
      >
        <div className="flex items-center justify-center gap-3">
          <div
            className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl2 transition ${
              dragOver ? 'bg-brand text-white' : 'bg-brand-soft text-brand group-hover:scale-105'
            }`}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M12 16V4m0 0 4 4m-4-4-4 4" strokeLinecap="round" />
              <path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" strokeLinecap="round" />
            </svg>
          </div>
          <div className="text-left">
            <p className="text-[13.5px] font-medium">
              {dragOver ? '松手即可上传' : '把客户图纸拖到这里'}
              <span className="text-muted"> 或 </span>
              <span className="text-brand underline decoration-brand/30 underline-offset-4">点击选择文件</span>
            </p>
            <p className="mt-1 text-[11.5px] text-slate-400">
              PDF / PNG / JPG / TIFF / WEBP · 单文件 ≤ 50 MB · 可多选 · DWG、DXF 请先转 PDF
            </p>
          </div>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          multiple
          className="hidden"
          onChange={(e) => {
            void send(Array.from(e.target.files ?? []));
            e.target.value = '';
          }}
        />
      </div>

      {busy && (
        <div className="flex items-center gap-2 rounded-lg border border-brand/20 bg-brand-soft px-3 py-2 text-sm text-brand">
          <span className="h-2 w-2 animate-pulse rounded-full bg-brand" />
          正在上传并计算文件指纹，请稍候…
        </div>
      )}

      {results.length > 0 && (
        <div className="card overflow-hidden">
          <div className="card-head">
            <h2 className="card-title">本次上传结果</h2>
            <span className="text-xs text-slate-400">{results.filter((r) => r.ok).length} 成功 / {results.length} 总计</span>
          </div>
          <ul className="divide-y divide-line">
            {results.map((r, i) => (
              <li key={`${r.file}-${i}`} className="animate-fade-up px-4 py-3 text-sm">
                <div className="flex items-start gap-3">
                  <span
                    className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs ${
                      r.ok ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'
                    }`}
                  >
                    {r.ok ? '✓' : '✕'}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium">{r.file}</span>
                      {r.duplicate && <span className="tag tag-yellow">重复文件</span>}
                    </div>
                    <div className="mt-0.5 text-slate-600">{r.message}</div>
                    {r.hint && <div className="mt-1 text-xs text-warn">{r.hint}</div>}
                  </div>
                  {r.id && (
                    <Link href={`/drawings/${r.id}/review`} className="btn btn-sm shrink-0">
                      去识别 / 核对 →
                    </Link>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
