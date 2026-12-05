import Link from 'next/link';
import { promises as fs } from 'fs';
import path from 'path';
import { supabaseAdmin } from '@/lib/supabase/server';
import { visionStatus } from '@/lib/ai/vision';
import { currentRole, uploadEnabled } from '@/lib/env';
import { deskParams } from '@/lib/desk/params';
import DeskClient, { type DeskDrawing, type DeskLog } from '@/components/desk/DeskClient';
import type { CaseItem, ParamReq } from '@/components/desk/DeskPanels';

export const dynamic = 'force-dynamic';

const STATUS_ORDER = ['uploaded', 'failed', 'parsing', 'parsed', 'reviewing', 'reviewed', 'card_generated', 'confirmed'];

type CaseRow = {
  id: string;
  drawing_id: string;
  field_key: string;
  field_label: string | null;
  field_value: string | null;
  corrected_value: string | null;
  review_note: string | null;
  review_status: string | null;
  confidence: number | null;
};

async function readParamRequests(): Promise<ParamReq[]> {
  try {
    const txt = await fs.readFile(path.join(process.cwd(), 'data', 'param_requests.json'), 'utf8');
    const arr = JSON.parse(txt);
    return Array.isArray(arr) ? (arr as ParamReq[]).slice(0, 50) : [];
  } catch {
    return [];
  }
}

export default async function DeskPage() {
  let drawings: DeskDrawing[] = [];
  let logs: DeskLog[] = [];
  let fieldRows: { drawing_id: string; review_status: string | null }[] = [];
  let caseRows: CaseRow[] = [];
  let setupError: string | null = null;

  try {
    const db = supabaseAdmin();
    const [drawingsRes, logsRes, fieldsRes, casesRes] = await Promise.all([
      db
        .from('drawings')
        .select('id, drawing_no, part_name, file_name, status, avg_confidence, uploaded_at')
        .order('uploaded_at', { ascending: false })
        .limit(200),
      db
        .from('ai_logs')
        .select('id, drawing_id, provider, model, task, latency_ms, status, error_message, created_at')
        .order('created_at', { ascending: false })
        .limit(40),
      db.from('drawing_fields').select('drawing_id, review_status').limit(20000),
      db
        .from('drawing_fields')
        .select('id, drawing_id, field_key, field_label, field_value, corrected_value, review_note, review_status, confidence')
        .in('review_status', ['rejected', 'corrected'])
        .limit(200),
    ]);
    if (drawingsRes.error) throw new Error(drawingsRes.error.message);
    drawings = (drawingsRes.data ?? []) as DeskDrawing[];
    logs = (logsRes.data ?? []) as DeskLog[];
    fieldRows = (fieldsRes.data ?? []) as { drawing_id: string; review_status: string | null }[];
    caseRows = (casesRes.data ?? []) as CaseRow[];
  } catch (e) {
    setupError = (e as Error).message;
  }

  const byId = new Map(drawings.map((d) => [d.id, d]));
  const cases: CaseItem[] = caseRows.map((c) => {
    const machine = (c.field_value ?? '').trim();
    const human = (c.corrected_value ?? '').trim();
    // 自动归因：不让人再填一遍"为什么错"，从两条值就能判定
    const kind =
      c.review_status === 'rejected' ? 'AI 多抽' : machine === '' ? 'AI 漏抽' : human === '' ? 'AI 多抽' : 'AI 值错';
    return {
      id: c.id,
      drawingId: c.drawing_id,
      drawingNo: byId.get(c.drawing_id)?.drawing_no ?? byId.get(c.drawing_id)?.file_name ?? c.drawing_id.slice(0, 8),
      partName: byId.get(c.drawing_id)?.part_name ?? '',
      fieldKey: c.field_key,
      fieldLabel: c.field_label ?? c.field_key,
      machineValue: machine,
      humanValue: human,
      note: c.review_note ?? '',
      status: c.review_status ?? 'corrected',
      kind,
      confidence: c.confidence === null ? null : Number(c.confidence),
      at: '',
    };
  });

  const params = deskParams();
  const requests = await readParamRequests();

  const counts = new Map<string, { total: number; done: number }>();
  for (const f of fieldRows) {
    const c = counts.get(f.drawing_id) ?? { total: 0, done: 0 };
    c.total += 1;
    if (f.review_status === 'confirmed' || f.review_status === 'corrected' || f.review_status === 'rejected') c.done += 1;
    counts.set(f.drawing_id, c);
  }

  const statusCount = (list: string[]) => drawings.filter((d) => list.includes(d.status)).length;
  const stats = [
    { key: 'queue', label: '待识别', value: statusCount(['uploaded', 'failed']), tone: 'text-sky-700' },
    { key: 'review', label: '待核对', value: statusCount(['parsed', 'reviewing']), tone: 'text-amber-700' },
    { key: 'card', label: '待出卡', value: statusCount(['reviewed']), tone: 'text-violet-700' },
    { key: 'sign', label: '待签审', value: statusCount(['card_generated']), tone: 'text-rose-700' },
    { key: 'done', label: '已确认', value: statusCount(['confirmed']), tone: 'text-emerald-700' },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.18em] text-slate-400">
            总控台 · DESK
          </div>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">图纸 → 工序卡 工作台</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            一条主线：收图 → 识别抽取 → 逐条核对 → 工序卡草稿 → 签审。AI 只出草稿，签审只认登录的人。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/" className="btn">
            经典列表
          </Link>
          {uploadEnabled() && (
            <Link href="/upload" className="btn btn-primary">
              上传图纸
            </Link>
          )}
        </div>
      </div>

      {setupError && (
        <div className="card border-amber-200 bg-amber-50/60">
          <div className="card-body text-sm">
            <p className="font-medium text-warn">读不到数据：{setupError}</p>
            <p className="mt-2 text-slate-700">
              先确认 <span className="mono">web/.env.local</span> 里的 Supabase URL / service_role key 正确，
              且测试库已执行 <span className="mono">db/001_init.sql</span>。
            </p>
          </div>
        </div>
      )}

      <DeskClient
        role={currentRole()}
        canUpload={uploadEnabled()}
        stats={stats}
        drawings={drawings}
        logs={logs}
        fieldCounts={Object.fromEntries(counts)}
        provider={visionStatus()}
        params={params}
        paramRequests={requests}
        cases={cases}
      />
    </div>
  );
}
