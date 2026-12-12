'use client';

/**
 * 根级兜底：连 layout 都挂掉时（典型就是旧 HTML 配新分片）接管整页。
 * 同样是「能自愈就自愈，不能自愈给一句人话」。
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const stale = /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed|MIME type of the script/i.test(
    String(error?.message ?? '')
  );

  return (
    <html lang="zh-CN">
      <body style={{ margin: 0, font: '14px/1.8 system-ui,-apple-system,"Microsoft YaHei",sans-serif', color: '#1f2937' }}>
        <div style={{ maxWidth: 620, margin: '80px auto', padding: '0 20px' }}>
          <h1 style={{ fontSize: 18, margin: '0 0 8px' }}>{stale ? '页面正在接新版本' : '页面没能加载出来'}</h1>
          <p style={{ color: '#6b7280', margin: '0 0 12px' }}>
            {stale
              ? '浏览器还拿着上一版的分片，请点下面按钮重新加载（或按 Ctrl+Shift+R 强制刷新）。'
              : '渲染出错。可以重新加载，或回到工作台从第一个分区继续。'}
          </p>
          <pre style={{ background: '#f8fafc', color: '#64748b', padding: 12, borderRadius: 8, fontSize: 12, whiteSpace: 'pre-wrap' }}>
            {String(error?.message ?? '未知错误').slice(0, 300)}
          </pre>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button onClick={() => reset()} style={{ padding: '6px 14px', borderRadius: 8, border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer' }}>
              重试
            </button>
            <button
              onClick={() => {
                try {
                  window.sessionStorage.clear();
                } catch {}
                window.location.href = '/';
              }}
              style={{ padding: '6px 14px', borderRadius: 8, border: '1px solid #2563eb', background: '#2563eb', color: '#fff', cursor: 'pointer' }}
            >
              回到工作台
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
