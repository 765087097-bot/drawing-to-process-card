/** @type {import('next').NextConfig} */
const nextConfig = {
  // 图纸预览走 Supabase 签名 URL，不做 next/image 优化
  images: { unoptimized: true },
  // 允许把构建产物写到独立目录：本机同时跑 dev 和 build 时互不踩 .next
  distDir: process.env.NEXT_DIST_DIR || '.next',
};

export default nextConfig;
