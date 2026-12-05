/**
 * 反向代理：把 pages.dev 的请求原样转发到 Vercel 生产站。
 * 目的：Vercel 的 *.vercel.app 在国内被 SNI 阻断，pages.dev 未阻断。
 * 浏览器始终停留在 pages.dev 域，登录 Cookie、302 跳转都在同源内完成。
 */
const ORIGIN = 'https://drawing-to-process-card.vercel.app';
const ORIGIN_HOST = 'drawing-to-process-card.vercel.app';

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const target = new URL(url.pathname + url.search, ORIGIN);

    const headers = new Headers(request.headers);
    headers.set('host', ORIGIN_HOST);
    headers.set('x-forwarded-host', url.host);
    headers.set('x-forwarded-proto', 'https');
    headers.delete('cf-connecting-ip');
    headers.delete('cf-ipcountry');
    headers.delete('cf-ray');
    headers.delete('cf-visitor');

    const hasBody = !(request.method === 'GET' || request.method === 'HEAD');

    let upstream;
    try {
      upstream = await fetch(target.toString(), {
        method: request.method,
        headers,
        redirect: 'manual',
        body: hasBody ? request.body : undefined,
      });
    } catch (err) {
      return new Response('上游不可达：' + (err && err.message ? err.message : String(err)), {
        status: 502,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }

    const outHeaders = new Headers(upstream.headers);

    // 把上游写死的 vercel 域名换成当前 pages.dev 域，避免浏览器被导去被墙地址
    const loc = outHeaders.get('location');
    if (loc && loc.includes(ORIGIN_HOST)) {
      outHeaders.set('location', loc.replaceAll(ORIGIN, url.origin));
    }

    const link = outHeaders.get('link');
    if (link && link.includes(ORIGIN_HOST)) {
      outHeaders.set('link', link.replaceAll(ORIGIN, url.origin));
    }

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: outHeaders,
    });
  },
};
