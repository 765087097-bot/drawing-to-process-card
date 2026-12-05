import Link from 'next/link';
import { supabaseAdmin } from '@/lib/supabase/server';
import { currentRole, uploadEnabled } from '@/lib/env';
import { can, type Role } from '@/lib/auth/roles';

export const dynamic = 'force-dynamic';

const STATUS: Record<string, { label: string; cls: string; bar: string }> = {
  uploaded: { label: '已上传', cls: 'bg-slate-100 text-slate-600', bar: 'bg-slate-300' },
  parsing: { label: '识别中', cls: 'bg-sky-50 text-sky-700', bar: 'bg-sky-400' },
  parsed: { label: '已识别', cls: 'bg-indigo-50 text-indigo-700', bar: 'bg-indigo-400' },
  reviewing: { label: '核对中', cls: 'bg-amber-50 text-amber-700', bar: 'bg-amber-400' },
  reviewed: { label: '已核对', cls: 'bg-amber-50 text-amber-700', bar: 'bg-amber-400' },
  card_generated: { label: '已出卡', cls: 'bg-violet-50 text-violet-700', bar: 'bg-violet-400' },
  confirmed: { label: '已确认', cls: 'bg-emerald-50 text-emerald-700', bar: 'bg-emerald-400' },
  failed: { label: '失败', cls: 'bg-rose-50 text-rose-700', bar: 'bg-rose-400' },
};

type Row = {
  id: string;
  drawing_no: string | null;
  part_name: string | null;
  file_name: string;
  status: string;
  uploaded_by: string;
  uploaded_at: string;
};

/** 每个角色下一步该干什么：让人打开页面就知道自己该处理哪一张 */
function nextAction(status: string, role: Role): { href: string; text: string; mine: boolean } {
  const hasCard = status === 'card_generated' || status === 'confirmed';
  const href = hasCard ? `/drawings/${'{id}'}/card` : `/drawings/${'{id}'}/review`;
  if (role === 'engineer') {
    if (status === 'uploaded' || status === 'failed') return { href, text: '识别', mine: true };
    if (status === 'parsed' || status === 'reviewing') return { href, text: '核对', mine: true };
    if (status === 'reviewed') return { href, text: '出卡', mine: true };
    if (hasCard) return { href, text: '查看卡', mine: false };
  }
  if (role === 'reviewer' && hasCard) return { href, text: '复核', mine: true };
  if (role === 'approver' && hasCard) return { href, text: '批准', mine: true };
  if (role === 'sales' && (status === 'uploaded' || status === 'failed'))
    return { href, text: '待识别', mine: false };
  return { href, text: hasCard ? '查看卡' : '查看', mine: false };
}

function relTime(iso: string) {
  const t = new Date(iso).getTime();
  const d = Date.now() - t;
  const m = Math.round(d / 60000);
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟前`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} 小时前`;
  return new Date(iso).toLocaleDateString('zh-CN');
}

export default async function HomePage() {
  const canUpload = uploadEnabled();
  const role = currentRole();
  let rows: Row[] = [];
  let setupError: string | null = null;

  try {
    const db = supabaseAdmin();
    const { data, error } = await db
      .from('drawings')
      .select('id, drawing_no, part_name, file_name, status, uploaded_by, uploaded_at')
      .order('uploaded_at', { ascending: false })
      .limit(200);
    if (error) throw new Error(error.message);
    rows = (data ?? []) as Row[];
  } catch (e) {
    setupError = (e as Error).message;
  }

  const stats = [
    { label: '图纸总数', value: rows.length, tone: 'text-ink' },
    { label: '待识别', value: rows.filter((r) => r.status === 'uploaded' || r.status === 'failed').length, tone: 'text-sky-700' },
    {
      label: '待核对',
      value: rows.filter((r) => r.status === 'parsed' || r.status === 'reviewing').length,
      tone: 'text-amber-700',
    },
    {
      label: '已确认',
      value: rows.filter((r) => r.status === 'confirmed' || r.status === 'card_generated').length,
      tone: 'text-emerald-700',
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">工作台</h1>
          <p className="mt-1 text-sm text-muted">
            上传 → 识别 → 核对 → 出卡 → 签审。任何一步都不会跳过人工。
          </p>
        </div>
        <div className="flex items-center gap-2">
          {can(role, 'viewMetrics') && (
            <Link href="/metrics" className="btn">
              看指标
            </Link>
          )}
          {canUpload && (
            <Link href="/upload" className="btn btn-primary">
              上传图纸
            </Link>
          )}
        </div>
      </div>

      {!setupError && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {stats.map((s) => (
            <div key={s.label} className="card px-4 py-3">
              <div className="text-[11px] uppercase tracking-wider text-slate-400">{s.label}</div>
              <div className={`mt-1 text-2xl font-semibold tabular-nums ${s.tone}`}>{s.value}</div>
            </div>
          ))}
        </div>
      )}

      {setupError && (
        <div className="card border-amber-200 bg-amber-50/60">
          <div className="card-body text-sm">
            <p className="font-medium text-warn">环境还没配好，页面暂时读不到数据</p>
            <p className="mt-2 text-slate-700">{setupError}</p>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-slate-700">
              <li>在 Supabase SQL Editor 执行 db/001_init.sql</li>
              <li>Storage 里新建私有桶 drawings 与 exports</li>
              <li>把 web/.env.example 复制为 web/.env.local，填入项目 URL 与 service_role key</li>
              <li>重启 npm run dev</li>
            </ol>
          </div>
        </div>
      )}

      {!setupError && rows.length === 0 && (
        <div className="card border-dashed p-12 text-center">
          <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-xl bg-brand-soft text-brand">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M4 16.5V7a2 2 0 0 1 2-2h9l5 5v8.5" strokeLinecap="round" />
              <path d="M4 16.5h16M4 16.5l2 3h12l2-3" strokeLinecap="round" />
            </svg>
          </div>
          <p className="text-sm text-muted">还没有图纸。</p>
          {canUpload && (
            <Link href="/upload" className="btn btn-primary mt-4">
              上传第一张图纸
            </Link>
          )}
        </div>
      )}

      {rows.length > 0 && (
        <div className="card overflow-hidden">
          <div className="card-head">
            <h2 className="card-title">图纸列表</h2>
            <span className="text-xs text-slate-400">最近 {rows.length} 张 · 按上传时间倒序</span>
          </div>
          <ul className="divide-y divide-line">
            {rows.map((r) => {
              const st = STATUS[r.status] ?? { label: r.status, cls: 'bg-slate-100 text-slate-600', bar: 'bg-slate-300' };
              const act = nextAction(r.status, role);
              const href = act.href.replace('{id}', r.id);
              return (
                <li key={r.id} className="group relative flex flex-wrap items-center gap-3 px-4 py-3 transition hover:bg-slate-50/80">
                  <span className={`absolute inset-y-0 left-0 w-[3px] ${st.bar}`} aria-hidden />
                  <div className="min-w-0 flex-1 pl-2">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">
                        {r.drawing_no ?? r.file_name}
                      </span>
                      {r.part_name && <span className="truncate text-xs text-muted">{r.part_name}</span>}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                      <span className="truncate">{r.file_name}</span>
                      <span>{r.uploaded_by}</span>
                      <span>{relTime(r.uploaded_at)}</span>
                      <span className="mono hidden sm:inline">{r.id.slice(0, 8)}</span>
                    </div>
                  </div>
                  <span className={`tag ${st.cls}`}>{st.label}</span>
                  <Link href={href} className={`btn btn-sm shrink-0 ${act.mine ? 'btn-primary' : ''}`}>
                    {act.text}
                    <span aria-hidden>→</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
