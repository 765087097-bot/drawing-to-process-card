import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { opt, num } from '@/lib/env';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 演示环境健康检查：一次请求同时探数据库与 OCR 服务。
 *
 * 为什么单独一个接口：出问题时最先要区分是"库连不上"还是"OCR 没起"。
 * 页面报 fetch failed 时，看这里的两项就能定位，不用逐个页面试。
 *
 * 返回 200 表示两项都通；任一项失败返回 503，并在 checks 里写明耗时与错误。
 */

interface Check {
  ok: boolean;
  latencyMs: number;
  detail?: string;
}

async function probeDb(): Promise<Check> {
  const started = Date.now();
  try {
    const db = supabaseAdmin();
    const { error } = await db.from('drawings').select('id', { count: 'exact', head: true });
    if (error) throw new Error(error.message);
    return { ok: true, latencyMs: Date.now() - started };
  } catch (e) {
    return { ok: false, latencyMs: Date.now() - started, detail: (e as Error).message.slice(0, 200) };
  }
}

async function probeOcr(): Promise<Check> {
  const started = Date.now();
  const base = opt('OCR_SERVICE_URL', 'http://127.0.0.1:8001').replace(/\/+$/, '');
  const timeout = Math.min(num('OCR_HEALTH_TIMEOUT_MS', 5000), 15000);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(`${base}/health`, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`OCR 返回 HTTP ${res.status}`);
    const body = (await res.json()) as { engine?: string; pid?: number };
    return {
      ok: true,
      latencyMs: Date.now() - started,
      detail: [body.engine, body.pid ? `pid=${body.pid}` : null].filter(Boolean).join(' '),
    };
  } catch (e) {
    const msg = (e as Error).name === 'AbortError' ? `超时（>${timeout}ms）` : (e as Error).message;
    return { ok: false, latencyMs: Date.now() - started, detail: msg.slice(0, 200) };
  } finally {
    clearTimeout(timer);
  }
}

export async function GET() {
  const started = Date.now();
  const [db, ocr] = await Promise.all([probeDb(), probeOcr()]);
  const ok = db.ok && ocr.ok;
  return NextResponse.json(
    {
      ok,
      ts: new Date().toISOString(),
      totalMs: Date.now() - started,
      checks: { db, ocr },
    },
    { status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } }
  );
}
