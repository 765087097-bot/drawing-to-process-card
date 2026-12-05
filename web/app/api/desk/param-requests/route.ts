import { NextRequest, NextResponse } from 'next/server';
import { promises as fs } from 'fs';
import path from 'path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { deskParams } from '@/lib/desk/params';
import { currentUser } from '@/lib/env';
import { supabaseAdmin } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * POST /api/desk/param-requests —— 参数变更申请
 * GET  /api/desk/param-requests —— 最近 50 条申请
 *
 * 为什么是「申请」而不是直接改：这些阈值同时决定评测口径，
 * 边跑边改会让「同一批图两次跑出不同结果」，论文数字就不可复现了。
 * 所以页面只收申请（必填原因），真正生效要改 .env.local 并重启，
 * 由管理员在下次评测前统一落。这是有意加的阻力。
 *
 * 存储：优先写 param_requests 表（db/009_param_requests.sql）。
 *      表还没建时退回本地 JSON（web/data/param_requests.json），
 *      保证本地开发能先跑起来；Vercel 文件系统只读，所以生产必须建表。
 *      响应里带 storage: 'db' | 'file'，页面据此提示。
 */

const FILE = path.join(process.cwd(), 'data', 'param_requests.json');
const TABLE = 'param_requests';

type Req = {
  id: string;
  key: string;
  label: string;
  from: string;
  to: string;
  reason: string;
  by: string;
  at: string;
  status: '待批' | '已采纳' | '已驳回';
};

function db(): SupabaseClient | null {
  try {
    return supabaseAdmin();
  } catch {
    return null;
  }
}

/** 表不存在 → 退回文件；其它错误（权限/网络）也要能判断出来，别把真故障当"没建表" */
function tableMissing(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  const code = String(err.code ?? '');
  const msg = String(err.message ?? '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    /relation .* does not exist/i.test(msg) ||
    /could not find the table/i.test(msg) ||
    /schema cache/i.test(msg)
  );
}

async function readFileRows(): Promise<Req[]> {
  try {
    const txt = await fs.readFile(FILE, 'utf8');
    const arr = JSON.parse(txt);
    return Array.isArray(arr) ? (arr as Req[]) : [];
  } catch {
    return [];
  }
}

async function writeFileRows(rows: Req[]): Promise<void> {
  await fs.mkdir(path.dirname(FILE), { recursive: true });
  await fs.writeFile(FILE, JSON.stringify(rows.slice(0, 200), null, 2), 'utf8');
}

type DbRow = {
  id: string;
  param_key: string;
  param_label: string | null;
  value_from: string | null;
  value_to: string;
  reason: string;
  requested_by: string;
  status: Req['status'];
  created_at: string;
};

function fromDb(r: DbRow): Req {
  return {
    id: r.id,
    key: r.param_key,
    label: r.param_label ?? r.param_key,
    from: r.value_from ?? '',
    to: r.value_to,
    reason: r.reason,
    by: r.requested_by,
    at: r.created_at,
    status: r.status,
  };
}

export async function GET() {
  const client = db();
  if (client) {
    const { data, error } = await client
      .from(TABLE)
      .select('id, param_key, param_label, value_from, value_to, reason, requested_by, status, created_at')
      .order('created_at', { ascending: false })
      .limit(50);
    if (!error && data) {
      const rows = (data as DbRow[]).map(fromDb);
      return NextResponse.json({ ok: true, storage: 'db', count: rows.length, rows });
    }
    if (error && !tableMissing(error)) {
      return NextResponse.json(
        { ok: false, message: `读取参数申请失败：${error.message}`, storage: 'db' },
        { status: 500 }
      );
    }
  }
  const rows = await readFileRows();
  return NextResponse.json({
    ok: true,
    storage: 'file',
    count: rows.length,
    rows: rows.slice(0, 50),
    note: 'param_requests 表还没建（db/009），当前用本地 JSON；生产环境必须建表，否则写不进去',
  });
}

export async function POST(req: NextRequest) {
  let body: { key?: string; to?: string; reason?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, message: '请求体不是 JSON' }, { status: 400 });
  }

  const key = (body.key ?? '').trim();
  const to = (body.to ?? '').trim();
  const reason = (body.reason ?? '').trim();
  const spec = deskParams().find((p) => p.key === key);
  if (!spec) return NextResponse.json({ ok: false, message: '没有这个参数' }, { status: 400 });
  if (!to) return NextResponse.json({ ok: false, message: '新值不能为空' }, { status: 400 });
  if (to.length > 120) return NextResponse.json({ ok: false, message: '新值太长（≤120 字）' }, { status: 400 });
  if (reason.length < 10) {
    return NextResponse.json({ ok: false, message: '原因至少写 10 个字：改阈值必须能解释为什么' }, { status: 400 });
  }
  if (to === spec.value) {
    return NextResponse.json({ ok: false, message: '新值和当前生效值一样，没必要申请' }, { status: 400 });
  }

  const client = db();
  if (client) {
    const { data, error } = await client
      .from(TABLE)
      .insert({
        param_key: key,
        param_label: spec.label,
        value_from: spec.value,
        value_to: to,
        reason,
        requested_by: currentUser(),
        status: '待批',
      })
      .select('id, param_key, param_label, value_from, value_to, reason, requested_by, status, created_at')
      .maybeSingle();

    if (!error && data) {
      return NextResponse.json({
        ok: true,
        storage: 'db',
        item: fromDb(data as DbRow),
        note: '已登记为待批。当前生效值不变——改 .env.local 并重启后才生效，避免边跑边改让评测不可复现。',
      });
    }
    if (error && !tableMissing(error)) {
      return NextResponse.json({ ok: false, message: `申请没写进去：${error.message}` }, { status: 500 });
    }
  }

  // 退化：本地 JSON
  const rows = await readFileRows();
  const item: Req = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    key,
    label: spec.label,
    from: spec.value,
    to,
    reason,
    by: currentUser(),
    at: new Date().toISOString(),
    status: '待批',
  };
  rows.unshift(item);
  try {
    await writeFileRows(rows);
  } catch (e) {
    return NextResponse.json(
      {
        ok: false,
        message: `申请没写进去：${(e as Error).message}`,
        hint: '生产环境文件系统只读，请先执行 db/009_param_requests.sql 建表',
      },
      { status: 500 }
    );
  }

  return NextResponse.json({
    ok: true,
    storage: 'file',
    item,
    note: '已登记为待批（本地 JSON）。当前生效值不变——改 .env.local 并重启后才生效。',
  });
}
