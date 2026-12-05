import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { need, opt } from '@/lib/env';

/**
 * 服务端专用 Supabase 客户端（service_role）。
 * 为什么用 service_role：数据库已开 RLS 且不给 anon 任何策略，
 * 所有读写都经过 Next.js API 路由，浏览器永远拿不到这个 key。
 */
let cached: SupabaseClient | null = null;

export function supabaseAdmin(): SupabaseClient {
  if (cached) return cached;
  cached = createClient(need('NEXT_PUBLIC_SUPABASE_URL'), need('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
    // Next 14 默认会缓存服务端 fetch 的 GET 响应；Supabase 的查询也走 fetch，
    // 会导致签审/导出读到旧状态（实测：卡片已 locked，导出仍看到 generated）。
    // 数据库查询必须每次实时，统一禁用缓存。
    global: {
      fetch: (input: RequestInfo | URL, init?: RequestInit) =>
        fetch(input, { ...init, cache: 'no-store' }),
    },
  });
  return cached;
}

export function bucketDrawings(): string {
  return opt('SUPABASE_BUCKET_DRAWINGS', 'drawings');
}

export function bucketExports(): string {
  return opt('SUPABASE_BUCKET_EXPORTS', 'exports');
}
