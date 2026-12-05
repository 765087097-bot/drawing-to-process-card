import { redirect } from 'next/navigation';
import Link from 'next/link';
import { supabaseAdmin } from '@/lib/supabase/server';
import { currentRole } from '@/lib/env';
import { can } from '@/lib/auth/roles';
import ConfirmQueue, { type DimensionItem, type FieldItem, type StepItem } from '@/components/ConfirmQueue';

export const dynamic = 'force-dynamic';

/**
 * 确认队列——全站唯一要求人动脑子的地方。
 *
 * 为什么要有这个页面：自动流水线把「识别 → 抽字段 → 出卡 → 规则校验」都跑完了，
 * 但工艺卡不能由 AI 单方面定稿。与其让人从头到尾点 20 次「确认」，
 * 不如把「AI 自己拿不准的」集中到一张清单里：有依据的工序、高置信字段已经在流水线里
 * 自动确认并留痕（reviewed_by='autopilot'），这里只留需要判断的。
 */

type CardRow = {
  id: string;
  card_no: string;
  drawing_id: string;
  status: string;
  blocked_count: number | null;
  warn_count: number | null;
};

type StepDb = {
  id: string;
  card_id: string;
  seq: number;
  step_no: string;
  step_name: string;
  step_content: string | null;
  unit_time_min: number | string | null;
  basis: string | null;
  needs_confirm: boolean;
};

type FieldDb = {
  id: string;
  drawing_id: string;
  field_key: string;
  field_label: string | null;
  field_value: string | null;
  value_num: number | string | null;
  tol_upper: number | string | null;
  tol_lower: number | string | null;
  unit: string | null;
  confidence: number | string | null;
  route: string | null;
  seq: number;
};

const CARD_OPEN = ['draft', 'generated', 'editing'];
const PAGE_SIZE = 60;

export default async function ConfirmPage({
  searchParams,
}: {
  searchParams?: { page?: string };
}) {
  const role = currentRole();
  if (!can(role, 'reviewFields') && !can(role, 'editCard')) redirect('/');

  const page = Math.max(1, Number.parseInt(searchParams?.page ?? '1', 10) || 1);
  const from = (page - 1) * PAGE_SIZE;

  let steps: StepItem[] = [];
  let fields: FieldItem[] = [];
  let dims: DimensionItem[] = [];
  let setupError: string | null = null;
  let stepTotal = 0;
  let fieldTotal = 0;

  try {
    const db = supabaseAdmin();

    const { data: cards, error: cErr } = await db
      .from('process_cards')
      .select('id, card_no, drawing_id, status, blocked_count, warn_count')
      .in('status', CARD_OPEN)
      .order('created_at', { ascending: false })
      .limit(40);
    if (cErr) throw new Error(cErr.message);

    const cardList = (cards ?? []) as CardRow[];
    const cardIds = cardList.map((c) => c.id);
    const drawingIds = [...new Set(cardList.map((c) => c.drawing_id))];

    const [stepsRes, fieldsRes] = await Promise.all([
      cardIds.length
        ? db
            .from('process_steps')
            .select(
              'id, card_id, seq, step_no, step_name, step_content, unit_time_min, basis, needs_confirm',
              { count: 'exact' }
            )
            .in('card_id', cardIds)
            .eq('step_status', 'draft')
            .order('card_id', { ascending: false })
            .order('seq', { ascending: true })
            .range(from, from + PAGE_SIZE - 1)
        : Promise.resolve({ data: [], error: null, count: 0 }),
      // 字段按「关键字段优先、置信度低的优先」排，最该看的排最前面
      db
        .from('drawing_fields')
        .select(
          'id, drawing_id, field_key, field_label, field_value, value_num, tol_upper, tol_lower, unit, confidence, route, seq',
          { count: 'exact' }
        )
        .eq('review_status', 'pending')
        .order('is_key_field', { ascending: false })
        .order('confidence', { ascending: true, nullsFirst: true })
        .limit(60),
    ]);

    if (stepsRes.error) throw new Error(stepsRes.error.message);
    if (fieldsRes.error) throw new Error(fieldsRes.error.message);
    stepTotal = stepsRes.count ?? 0;
    fieldTotal = fieldsRes.count ?? 0;

    const stepRows = (stepsRes.data ?? []) as StepDb[];
    const fieldRows = (fieldsRes.data ?? []) as FieldDb[];
    const extraIds = [...new Set(fieldRows.map((f) => f.drawing_id).filter((id) => !drawingIds.includes(id)))];

    const { data: dExtra } = extraIds.length
      ? await db.from('drawings').select('id, drawing_no, part_name').in('id', extraIds)
      : { data: [] as { id: string; drawing_no: string | null; part_name: string | null }[] };
    const { data: dMain } = drawingIds.length
      ? await db.from('drawings').select('id, drawing_no, part_name').in('id', drawingIds)
      : { data: [] as { id: string; drawing_no: string | null; part_name: string | null }[] };

    const drawingMap = new Map<string, { drawing_no: string | null; part_name: string | null }>();
    for (const d of [...(dMain ?? []), ...(dExtra ?? [])]) drawingMap.set(d.id, d);
    const cardMap = new Map(cardList.map((c) => [c.id, c]));

    steps = stepRows.map((s) => {
      const card = cardMap.get(s.card_id);
      const drawing = card ? drawingMap.get(card.drawing_id) : undefined;
      return {
        id: s.id,
        cardId: s.card_id,
        cardNo: card?.card_no ?? '',
        drawingNo: drawing?.drawing_no ?? '未编号',
        partName: drawing?.part_name ?? '',
        stepNo: s.step_no,
        stepName: s.step_name,
        content: s.step_content ?? '',
        unitTime: s.unit_time_min === null ? null : Number(s.unit_time_min),
        basis: s.basis ?? '',
        needsConfirm: Boolean(s.needs_confirm),
        blocked: (card?.blocked_count ?? 0) > 0,
      };
    });

    // 「尺寸与公差」单独成表：一张图纸的多个尺寸合成一屏，一次提交，
    // 避免人工为了 6 个尺寸点 6 次「确认」。其余字段仍按行处理。
    const dimRows: DimensionItem[] = [];
    fields = [];
    for (const f of fieldRows) {
      const drawing = drawingMap.get(f.drawing_id);
      if (f.field_key === 'dimension') {
        dimRows.push({
          id: f.id,
          drawingId: f.drawing_id,
          drawingNo: drawing?.drawing_no ?? '未编号',
          partName: drawing?.part_name ?? '',
          seq: f.seq,
          nominal: f.value_num === null ? null : Number(f.value_num),
          tolUpper: f.tol_upper === null ? null : Number(f.tol_upper),
          tolLower: f.tol_lower === null ? null : Number(f.tol_lower),
          unit: f.unit ?? '',
          raw: f.field_value ?? '',
          confidence: f.confidence === null ? null : Number(f.confidence),
        });
        continue;
      }
      const shown =
        f.field_value ?? (f.value_num !== null ? `${f.value_num}${f.unit ?? ''}` : '');
      fields.push({
        id: f.id,
        drawingId: f.drawing_id,
        drawingNo: drawing?.drawing_no ?? '未编号',
        partName: drawing?.part_name ?? '',
        label: f.field_label ?? f.field_key,
        value: shown,
        unit: f.unit ?? '',
        confidence: f.confidence === null ? null : Number(f.confidence),
        route: f.route ?? 'manual',
      });
    }
    dimRows.sort((a, b) => a.drawingId.localeCompare(b.drawingId) || a.seq - b.seq);
    dims = dimRows;
    fieldTotal = fields.length + dims.length;
  } catch (e) {
    setupError = (e as Error).message;
  }

  const total = stepTotal + fieldTotal;
  const totalPages = Math.max(1, Math.ceil(stepTotal / PAGE_SIZE));
  const shownTo = Math.min(from + steps.length, stepTotal);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">待确认</h1>
        <p className="mt-1 text-sm text-muted">
          识别、抽字段、出卡、规则校验已经自动跑完。这里只剩 AI 拿不准、或规则要求人拍板的部分。
        </p>
      </div>

      {setupError && (
        <div className="card border-amber-200 bg-amber-50/60">
          <div className="card-body text-sm text-slate-700">
            <p className="font-medium text-warn">读不到数据</p>
            <p className="mt-2">{setupError}</p>
          </div>
        </div>
      )}

      {!setupError && (
        <>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="tabular-nums text-slate-700">
              共 <b className="text-ink">{total}</b> 处
            </span>
            <span className="text-slate-400">·</span>
            <span className="text-slate-600">工序 {stepTotal}</span>
            <span className="text-slate-600">字段 {fieldTotal}</span>
            {dims.length > 0 && (
              <span className="text-slate-500">（其中尺寸 {dims.length} 条已并表）</span>
            )}
            {stepTotal > 0 && (
              <span className="text-slate-400">
                第 {from + 1}–{shownTo} 道
              </span>
            )}
            <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[12px] text-emerald-700">
              其余已由流水线自动确认并留痕
            </span>
          </div>

          <ConfirmQueue steps={steps} fields={fields} dims={dims} />

          {totalPages > 1 && (
            <div className="flex items-center justify-center gap-2 pt-2 text-[13px]">
              {page > 1 && (
                <Link href={`/confirm?page=${page - 1}`} className="btn">
                  上一页
                </Link>
              )}
              <span className="tabular-nums text-slate-500">
                {page} / {totalPages}
              </span>
              {page < totalPages && (
                <Link href={`/confirm?page=${page + 1}`} className="btn">
                  下一页
                </Link>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
