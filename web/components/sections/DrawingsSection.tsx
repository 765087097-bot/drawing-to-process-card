import Link from 'next/link';
import { redirect } from 'next/navigation';
import { supabaseAdmin } from '@/lib/supabase/server';
import { currentRole, uploadEnabled } from '@/lib/env';
import { can, type Role } from '@/lib/auth/roles';
import AssistantBar from '@/components/AssistantBar';

const PAGE_SIZE = 25;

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

/** 分段筛选：标签与统计卡共用同一组状态集合，避免两处口径不一致 */
const TABS: { key: string; label: string; statuses: string[] | null; hint: string }[] = [
  { key: 'all', label: '全部', statuses: null, hint: '按上传时间倒序' },
  { key: 'todo', label: '待识别', statuses: ['uploaded', 'failed'], hint: '上传后还没解析出字段' },
  { key: 'review', label: '待核对', statuses: ['parsed', 'reviewing', 'reviewed'], hint: '字段或工序还没人工确认' },
  { key: 'done', label: '已完成', statuses: ['card_generated', 'confirmed'], hint: '已出卡或已确认' },
];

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

export default async function DrawingsSection({
  params,
}: {
  params?: { dpage?: string; dstatus?: string; dq?: string };
}) {
  const canUpload = uploadEnabled();
  const role = currentRole();

  const tab = TABS.find((t) => t.key === params?.dstatus) ?? TABS[0];
  const rawTerm = (params?.dq ?? '').trim().slice(0, 40);
  // PostgREST 的 or 过滤器用逗号与括号分隔，关键字里的这些字符先抹掉
  const term = rawTerm.replace(/[%,()*]/g, ' ').replace(/\s+/g, ' ').trim();
  const page = Math.max(1, Number.parseInt(params?.dpage ?? '1', 10) || 1);
  const from = (page - 1) * PAGE_SIZE;

  const COLS = 'id, drawing_no, part_name, file_name, status, uploaded_by, uploaded_at';

  // 单页化之后，图纸区的翻页/筛选都落回 / 的锚点，不再整页跳走
  const hrefFor = (p: number) => {
    const sp = new URLSearchParams();
    if (tab.key !== 'all') sp.set('dstatus', tab.key);
    if (term) sp.set('dq', term);
    if (p > 1) sp.set('dpage', String(p));
    const s = sp.toString();
    return s ? `/?${s}#drawings` : '/#drawings';
  };

  let rows: Row[] = [];
  let total = 0;
  let totalPages = 1;
  let setupError: string | null = null;
  let pendingCount = 0;
  let counts = { all: 0, todo: 0, review: 0, done: 0 };

  try {
    const db = supabaseAdmin();

    const head = (statuses: string[] | null) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let s: any = db.from('drawings').select('id', { count: 'exact', head: true });
      if (statuses) s = s.in('status', statuses);
      return s;
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let listQuery: any = db
      .from('drawings')
      .select(COLS, { count: 'exact' })
      .order('uploaded_at', { ascending: false })
      .range(from, from + PAGE_SIZE - 1);
    if (tab.statuses) listQuery = listQuery.in('status', tab.statuses);
    if (term) listQuery = listQuery.or(`drawing_no.ilike.%${term}%,file_name.ilike.%${term}%`);

    const [listRes, allRes, todoRes, reviewRes, doneRes] = await Promise.all([
      listQuery,
      head(null),
      head(TABS[1].statuses),
      head(TABS[2].statuses),
      head(TABS[3].statuses),
    ]);

    // 「待确认」= 流水线跑完但仍需人拍板的：工序草稿 + 未核对字段
    const [stepPend, fieldPend] = await Promise.all([
      db.from('process_steps').select('id', { count: 'exact', head: true }).eq('step_status', 'draft'),
      db.from('drawing_fields').select('id', { count: 'exact', head: true }).eq('review_status', 'pending'),
    ]);
    pendingCount = (stepPend.count ?? 0) + (fieldPend.count ?? 0);

    if (listRes.error) throw new Error(listRes.error.message);
    rows = (listRes.data ?? []) as Row[];
    total = listRes.count ?? rows.length;
    totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

    counts = {
      all: allRes.count ?? 0,
      todo: todoRes.count ?? 0,
      review: reviewRes.count ?? 0,
      done: doneRes.count ?? 0,
    };
  } catch (e) {
    setupError = (e as Error).message;
  }

  // 翻过尾页（删过数据、或手改了 page 参数）就退回最后一页，而不是给一片空白
  if (!setupError && total > 0 && page > totalPages) redirect(hrefFor(totalPages));

  const stats = [
    { label: '图纸总数', value: counts.all, tone: 'text-ink' },
    { label: '待识别', value: counts.todo, tone: 'text-sky-700' },
    { label: '待核对', value: counts.review, tone: 'text-amber-700' },
    { label: '已完成', value: counts.done, tone: 'text-emerald-700' },
  ];

  // 页码窗口：当前页左右各两页，边长固定，避免 21 个页码挤成一条
  const winStart = Math.max(1, Math.min(page - 2, totalPages - 4));
  const pageNums = Array.from({ length: Math.min(5, totalPages) }, (_, i) => winStart + i);

  const filtered = tab.key !== 'all' || Boolean(term);
  const shownFrom = total === 0 ? 0 : from + 1;
  const shownTo = Math.min(from + rows.length, total);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">图纸</h1>
          <p className="mt-1 text-sm text-muted">
            上传后自动识别、出卡、跑规则；只有 AI 拿不准的地方停下来问你。
          </p>
        </div>
        <div className="flex items-center gap-2">
          {can(role, 'reviewFields') && (
            <a
              href="#confirm"
              className={`btn ${pendingCount > 0 ? 'btn-primary' : ''}`}
            >
              待确认
              {pendingCount > 0 && (
                <span className="ml-1.5 rounded-full bg-white/20 px-1.5 text-[11px] tabular-nums">
                  {pendingCount}
                </span>
              )}
            </a>
          )}
          {can(role, 'viewMetrics') && (
            <a href="#metrics" className="btn">
              看指标
            </a>
          )}
          {canUpload && (
            <a href="#upload" className="btn btn-primary">
              上传图纸
            </a>
          )}
        </div>
      </div>

      {can(role, 'reviewFields') && <AssistantBar />}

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

      {!setupError && counts.all === 0 && (
        <div className="card border-dashed p-12 text-center">
          <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-xl bg-brand-soft text-brand">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M4 16.5V7a2 2 0 0 1 2-2h9l5 5v8.5" strokeLinecap="round" />
              <path d="M4 16.5h16M4 16.5l2 3h12l2-3" strokeLinecap="round" />
            </svg>
          </div>
          <p className="text-sm text-muted">还没有图纸。</p>
          {canUpload && (
            <a href="#upload" className="btn btn-primary mt-4">
              上传第一张图纸
            </a>
          )}
        </div>
      )}

      {!setupError && counts.all > 0 && (
        <div className="card overflow-hidden">
          {/* 筛选条：纯链接与 GET 表单，不依赖 JS */}
          <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
            <nav className="flex flex-wrap items-center gap-1">
              {TABS.map((t) => {
                const active = t.key === tab.key;
                const n = counts[t.key as keyof typeof counts];
                return (
                  <Link
                    key={t.key}
                    href={
                      t.key === 'all'
                        ? term
                          ? `/?dq=${encodeURIComponent(term)}#drawings`
                          : '/#drawings'
                        : `/?dstatus=${t.key}${term ? `&dq=${encodeURIComponent(term)}` : ''}#drawings`
                    }
                    className={`rounded-lg px-2.5 py-1 text-[12.5px] transition ${
                      active
                        ? 'bg-brand-soft font-medium text-brand'
                        : 'text-slate-500 hover:bg-slate-100 hover:text-ink'
                    }`}
                    aria-current={active ? 'page' : undefined}
                  >
                    {t.label}
                    <span className={`ml-1.5 tabular-nums ${active ? 'text-brand/60' : 'text-slate-400'}`}>{n}</span>
                  </Link>
                );
              })}
            </nav>

            <form action="/#drawings" method="get" className="ml-auto flex items-center gap-2">
              {tab.key !== 'all' && <input type="hidden" name="dstatus" value={tab.key} />}
              <input
                name="dq"
                defaultValue={rawTerm}
                placeholder="按图号或文件名搜"
                className="h-8 w-44 rounded-lg border border-line bg-white px-2.5 text-[12.5px] outline-none transition placeholder:text-slate-400 focus:border-brand/60 focus:ring-2 focus:ring-brand/15"
              />
              <button type="submit" className="btn btn-sm">
                搜索
              </button>
              {filtered && (
                <a href="/#drawings" className="text-[12px] text-slate-400 underline-offset-2 hover:text-ink hover:underline">
                  清除
                </a>
              )}
            </form>
          </div>

          {rows.length === 0 ? (
            <div className="px-4 py-14 text-center">
              <p className="text-sm text-muted">没有符合条件的图纸。</p>
              <Link href="/" className="mt-3 inline-block text-[12.5px] text-brand hover:underline">
                查看全部 {counts.all} 张
              </Link>
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {rows.map((r) => {
                const st = STATUS[r.status] ?? {
                  label: r.status,
                  cls: 'bg-slate-100 text-slate-600',
                  bar: 'bg-slate-300',
                };
                const act = nextAction(r.status, role);
                const href = act.href.replace('{id}', r.id);
                return (
                  <li
                    key={r.id}
                    className="group relative flex flex-wrap items-center gap-3 px-4 py-3 transition hover:bg-slate-50/80"
                  >
                    <span className={`absolute inset-y-0 left-0 w-[3px] ${st.bar}`} aria-hidden />
                    <div className="min-w-0 flex-1 pl-2">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium">{r.drawing_no ?? r.file_name}</span>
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
          )}

          {/* 分页 */}
          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-2.5">
              <span className="text-[11.5px] text-slate-400 tabular-nums">
                第 {shownFrom}–{shownTo} 张 / 共 {total} 张 · 第 {page} / {totalPages} 页
              </span>
              <nav className="flex items-center gap-1">
                {page > 1 ? (
                  <Link href={hrefFor(page - 1)} className="btn btn-sm" rel="prev">
                    上一页
                  </Link>
                ) : (
                  <span className="btn btn-sm pointer-events-none opacity-40">上一页</span>
                )}
                {pageNums.map((p) => (
                  <Link
                    key={p}
                    href={hrefFor(p)}
                    className={`grid h-7 w-7 place-items-center rounded-md text-[12px] tabular-nums transition ${
                      p === page ? 'bg-ink text-white' : 'text-slate-500 hover:bg-slate-100'
                    }`}
                    aria-current={p === page ? 'page' : undefined}
                  >
                    {p}
                  </Link>
                ))}
                {page < totalPages ? (
                  <Link href={hrefFor(page + 1)} className="btn btn-sm" rel="next">
                    下一页
                  </Link>
                ) : (
                  <span className="btn btn-sm pointer-events-none opacity-40">下一页</span>
                )}
              </nav>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
