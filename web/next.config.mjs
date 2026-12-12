/**
 * 构建号：每个构建一个短 id，写到左栏底部。
 * 浏览器上显示的构建号和服务端一致，才能确认「你看的是这一版」；
 * 不一致就说明拿到了旧缓存，error.tsx 会顺手自愈。
 */
const now = new Date();
const stamp = `${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(
  now.getHours()
).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
const BUILD_ID = (process.env.NEXT_PUBLIC_BUILD_ID || `b${stamp}`).toString();

/** @type {import('next').NextConfig} */
const nextConfig = {
  // 图纸预览走 Supabase 签名 URL，不做 next/image 优化
  images: { unoptimized: true },
  // 允许把构建产物写到独立目录：本机同时跑 dev 和 build 时互不踩 .next
  distDir: process.env.NEXT_DIST_DIR || '.next',
  env: { NEXT_PUBLIC_BUILD_ID: BUILD_ID },
  /**
   * 缓存策略：页面文档一律不缓存，静态分片永久缓存。
   *
   * 这是「Application error: a client-side exception」最常见的成因——
   * 浏览器留着上一版 HTML，却去取已经被新构建替换掉的 JS 分片。
   * 文档不进缓存，就不会再出现新旧混搭。
   */
  async headers() {
    return [
      {
        source: '/:path((?!_next/static|_next/image|favicon\\.ico).*)',
        headers: [{ key: 'Cache-Control', value: 'no-store, no-cache, must-revalidate' }],
      },
      {
        source: '/_next/static/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
    ];
  },
};

export default nextConfig;
