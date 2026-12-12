'use client';

import { useEffect } from 'react';

/**
 * 出错兜底页。
 *
 * 绝大多数「Application error / 点了没反应」不是业务坏了，而是浏览器还拿着上一版的分片：
 * 新构建把旧 chunk 换掉了，旧 HTML 去取不存在的 JS，hydration 直接失败。
 * 所以这里识别「分片加载失败」，一分钟内自动硬刷新一次自愈；
 * 其它错误给出可读说明，别让人对着白屏猜。
 */
export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const stale = /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed|MIME type of the script/i.test(
    String(error?.message ?? '')
  );

  useEffect(() => {
    if (!stale) return;
    const KEY = 'pc:chunk-reload-at';
    const last = Number(window.sessionStorage.getItem(KEY) ?? 0);
    if (Date.now() - last < 60_000) return; // 一分钟内只自愈一次，避免死循环
    window.sessionStorage.setItem(KEY, String(Date.now()));
    window.location.reload();
  }, [stale]);

  return (
    <div className="mx-auto max-w-[620px] py-16">
      <div className="card">
        <div className="card-body space-y-3">
          <p className="text-base font-semibold">{stale ? '页面正在接新版本' : '这一块没能渲染出来'}</p>
          <p className="text-sm text-muted">
            {stale
              ? '浏览器还拿着上一版的分片文件，正在自动重新加载。如果 3 秒后还停在这里，点下面的「重新加载」。'
              : '数据查询或组件渲染出错，页面其它分区不受影响。可以先重试，仍然不行再回到工作台。'}
          </p>
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-[11.5px] text-slate-500">
            {String(error?.message ?? '未知错误').slice(0, 240)}
            {error?.digest ? ` · ${error.digest}` : ''}
          </p>
          <div className="flex gap-2">
            <button className="btn btn-primary" onClick={() => reset()}>
              重试
            </button>
            <button className="btn" onClick={() => window.location.reload()}>
              重新加载
            </button>
            <a className="btn" href="/">
              回到工作台
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
