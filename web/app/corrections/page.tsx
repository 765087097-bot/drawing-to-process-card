import { supabaseAdmin } from '@/lib/supabase/server';
import { collectCorrectionInsights, STEP_FIELD_LABELS } from '@/lib/process/feedback';
import LedgerAnalyst from '@/components/LedgerAnalyst';

export const dynamic = 'force-dynamic';

/**
 * 修正台账：只统计真实人工改过的内容，用来回答两个问题——
 *   ① 哪些字段/工序最容易被 AI 做错（改进提示词与规则）；
 *   ② 越用是否越准（按图纸看改错率，样本不足时明确写“暂不能判断趋势”）。
 *
 * 这里不展示模型自评分数：自评不是实测，不能拿来证明准确率。
 */

interface FieldRow {
  drawing_id: string;
  field_key: string;
  field_label: string | null;
  field_value: string | null;
  corrected_value: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
}
interface AccuracyRow {
  field_key: string;
  total: number;
  reviewed: number;
  corrected: number;
  accuracy: number | null;
}
interface EditRow {
  card_id: string;
  step_id: string;
  field: string;
  old_value: string | null;
  new_value: string | null;
  actor: string;
  created_at: string;
}
interface StepRow {
  id: string;
  step_no: string;
  step_name: string;
  step_status: string;
}

function pct(n: number, d: number): string {
  if (!d) return '—';
  return `${((n / d) * 100).toFixed(1)}%（${n}/${d}）`;
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-line bg-white p-4">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-1 text-xl font-semibold tracking-tight">{value}</p>
      {sub && <p className="mt-1 text-xs text-slate-500">{sub}</p>}
    </div>
  );
}

export default async function CorrectionsPage() {
  const db = supabaseAdmin();

  const [fieldsRes, accuracyRes, editsRes, stepIdsRes, stepsRes] = await Promise.all([
    db
      .from('drawing_fields')
      .select('drawing_id, field_key, field_label, field_value, corrected_value, reviewed_by, reviewed_at, review_note')
      .eq('review_status', 'corrected')
      .order('reviewed_at', { ascending: false })
      .limit(50),
    db.from('v_field_accuracy').select('*').limit(200),
    db
      .from('step_edits')
      .select('card_id, step_id, field, old_value, new_value, actor, created_at')
      .order('created_at', { ascending: false })
      .limit(50),
    // 分子要算全部被改过的工序，不能被“最近 50 条”截断
    db.from('step_edits').select('step_id'),
    db.from('process_steps').select('id, step_no, step_name, step_status').limit(5000),
  ]);

  const fields = (fieldsRes.data ?? []) as FieldRow[];
  const accuracy = (accuracyRes.data ?? []) as AccuracyRow[];
  const stepEditAvailable = !editsRes.error;
  const edits = (editsRes.data ?? []) as EditRow[];
  const steps = (stepsRes.data ?? []) as StepRow[];
  const stepMap = new Map(steps.map((s) => [s.id, s]));

  const drawingIds = [...new Set(fields.map((f) => f.drawing_id))];
  const drawings = drawingIds.length
    ? (((await db.from('drawings').select('id, drawing_no').in('id', drawingIds)).data ?? []) as {
        id: string;
        drawing_no: string | null;
      }[])
    : [];
  const drawingMap = new Map(drawings.map((d) => [d.id, d.drawing_no]));

  const cardIds = [...new Set(edits.map((e) => e.card_id))];
  const cards = cardIds.length
    ? (((await db.from('process_cards').select('id, card_no, card_version').in('id', cardIds)).data ?? []) as {
        id: string;
        card_no: string;
        card_version: number;
      }[])
    : [];
  const cardMap = new Map(cards.map((c) => [c.id, c]));

  const { insights } = await collectCorrectionInsights(db);

  const reviewedTotal = accuracy.reduce((n, a) => n + a.reviewed, 0);
  const correctedTotal = accuracy.reduce((n, a) => n + a.corrected, 0);
  const confirmedSteps = steps.filter((s) => s.step_status !== 'draft');
  const editedStepIds = new Set(
    ((stepIdsRes.data ?? []) as { step_id: string }[]).map((r) => r.step_id)
  );

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">修正台账</h1>
        <p className="mt-1 text-xs text-slate-500">
          只统计人工真实改过的字段和工序。没有修改记录时显示“—”，不用 0 冒充准确。
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Stat
          label="字段改错率"
          value={pct(correctedTotal, reviewedTotal)}
          sub={`改对 ${correctedTotal} 个 / 复核 ${reviewedTotal} 个字段（分母是已复核数）`}
        />
        <Stat
          label="工序修改率"
          value={stepEditAvailable ? pct(editedStepIds.size, confirmedSteps.length) : '—'}
          sub={
            stepEditAvailable
              ? `有修改记录的工序 ${editedStepIds.size} 道 / 已确认工序 ${confirmedSteps.length} 道`
              : 'step_edits 表未创建（执行 db/005_patch_step_edits.sql 后才有数据）'
          }
        />
        <Stat
          label="最近修改记录"
          value={stepEditAvailable ? String(edits.length) : '—'}
          sub={stepEditAvailable ? '仅统计最近 50 条工序修改' : '字段修正不受影响'}
        />
      </div>

      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold">改进建议（按真实修改次数排序）</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            只列出现 ≥2 次的修改，避免被单张图纸的特殊情况带偏；这些提醒会随生成 prompt 一起给模型。
          </p>
        </div>
        {insights.filter((i) => i.count >= 2).length === 0 ? (
          <p className="rounded-lg border border-line bg-white p-4 text-sm text-slate-400">
            还没有反复出现的修改（同一项至少 2 次）——样本不足时不做“规律”结论。
          </p>
        ) : (
          <ul className="space-y-2">
            {insights
              .filter((i) => i.count >= 2)
              .map((i) => (
                <li key={`${i.kind}-${i.key}`} className="rounded-lg border border-line bg-white p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className={`tag ${i.kind === 'field' ? 'bg-blue-50 text-blue-700' : 'bg-amber-50 text-amber-700'}`}>
                      {i.kind === 'field' ? '字段抽取' : '工序生成'}
                    </span>
                    <span className="font-medium text-slate-700">{i.label}</span>
                    <span className="text-slate-500">被人工修改 {i.count} 次</span>
                  </div>
                  {i.examples.length > 0 && (
                    <p className="mt-1 text-xs text-slate-600">例：{i.examples.join('；')}</p>
                  )}
                </li>
              ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold">字段修正（最近 50 条）</h2>
          <p className="mt-0.5 text-xs text-slate-500">原识别值保留在 field_value，人工改后的值在 corrected_value，可用于回溯。</p>
        </div>
        <div className="overflow-hidden rounded-lg border border-line bg-white">
          <table className="tbl text-xs">
            <thead>
              <tr>
                <th>图纸</th>
                <th>字段</th>
                <th>原值 → 改后</th>
                <th>复核人</th>
                <th>时间</th>
                <th>备注</th>
              </tr>
            </thead>
            <tbody>
              {fields.length === 0 ? (
                <tr>
                  <td colSpan={6} className="text-slate-400">
                    还没有字段修正记录
                  </td>
                </tr>
              ) : (
                fields.map((f, idx) => (
                  <tr key={`${f.drawing_id}-${f.field_key}-${idx}`}>
                    <td>{drawingMap.get(f.drawing_id) ?? f.drawing_id.slice(0, 8)}</td>
                    <td>
                      {f.field_label ?? f.field_key}
                      <span className="ml-1 font-mono text-slate-400">{f.field_key}</span>
                    </td>
                    <td className="text-slate-600">
                      「{f.field_value ?? '空'}」→「{f.corrected_value ?? '空'}」
                    </td>
                    <td>{f.reviewed_by ?? '—'}</td>
                    <td className="text-slate-400">
                      {f.reviewed_at ? new Date(f.reviewed_at).toLocaleString('zh-CN') : '—'}
                    </td>
                    <td className="text-slate-500">{f.review_note ?? '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold">工序修改（最近 50 条）</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            记录“改前 → 改后”。{!stepEditAvailable && '当前未创建 step_edits 表，执行 005 后开始记录。'}
          </p>
        </div>
        <div className="overflow-hidden rounded-lg border border-line bg-white">
          <table className="tbl text-xs">
            <thead>
              <tr>
                <th>工序卡</th>
                <th>工序</th>
                <th>修改项</th>
                <th>改前 → 改后</th>
                <th>修改人</th>
                <th>时间</th>
              </tr>
            </thead>
            <tbody>
              {!stepEditAvailable ? (
                <tr>
                  <td colSpan={6} className="text-slate-400">
                    尚未执行 db/005_patch_step_edits.sql
                  </td>
                </tr>
              ) : edits.length === 0 ? (
                <tr>
                  <td colSpan={6} className="text-slate-400">
                    还没有工序修改记录（只记录 005 执行后的编辑）
                  </td>
                </tr>
              ) : (
                edits.map((e, idx) => {
                  const card = cardMap.get(e.card_id);
                  const step = stepMap.get(e.step_id);
                  return (
                    <tr key={`${e.step_id}-${e.field}-${idx}`}>
                      <td>
                        {card ? `${card.card_no} v${card.card_version}` : e.card_id.slice(0, 8)}
                      </td>
                      <td>{step ? `${step.step_no} ${step.step_name}` : e.step_id.slice(0, 8)}</td>
                      <td>{STEP_FIELD_LABELS[e.field] ?? e.field}</td>
                      <td className="text-slate-600">
                        「{e.old_value ?? '空'}」→「{e.new_value ?? '空'}」
                      </td>
                      <td>{e.actor}</td>
                      <td className="text-slate-400">{new Date(e.created_at).toLocaleString('zh-CN')}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      <LedgerAnalyst />

      <p className="pb-4 text-xs text-slate-400">
        数据来源：drawing_fields / step_edits / v_field_accuracy / process_steps。
        “改错率”的分母是已复核字段数，不是全部图纸字段；“工序修改率”的分母是已确认工序数。
      </p>
    </div>
  );
}
