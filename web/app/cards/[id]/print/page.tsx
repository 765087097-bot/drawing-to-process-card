import Link from 'next/link';
import { notFound } from 'next/navigation';
import PrintButton from '@/components/PrintButton';
import { supabaseAdmin } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * 打印视图：已锁定/已导出的工序卡才可打印（浏览器“打印 / 另存 PDF”）。
 * 这里不复刻签审流程，只做可下发的纸质版：抬头、工序表、签字栏、锁定哈希。
 */
export default async function PrintCardPage({ params }: { params: { id: string } }) {
  const db = supabaseAdmin();
  const { data: card } = await db.from('process_cards').select('*').eq('id', params.id).maybeSingle();
  if (!card) notFound();

  const [{ data: drawing }, { data: fields }, { data: steps }, { data: signoffs }] = await Promise.all([
    db
      .from('drawings')
      .select('drawing_no, part_name, drawing_version')
      .eq('id', card.drawing_id)
      .maybeSingle(),
    db
      .from('drawing_fields')
      .select('field_key, field_value, corrected_value, review_status')
      .eq('drawing_id', card.drawing_id),
    db.from('process_steps').select('*').eq('card_id', card.id).order('seq'),
    db
      .from('card_signoffs')
      .select('role, actor, action, created_at')
      .eq('card_id', card.id)
      .order('created_at', { ascending: true }),
  ]);

  const printable = ['locked', 'exported'].includes(card.status);
  if (!printable) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        <p className="font-medium">当前状态「{card.status}」不能打印。</p>
        <p className="mt-1">必须先完成四级签审（文控 / 工艺 / 质量 / 主管）并锁定，避免把未生效草稿带到车间。</p>
        <Link href={`/drawings/${card.drawing_id}/card`} className="mt-3 inline-block text-brand underline">
          返回工序卡
        </Link>
      </div>
    );
  }

  const fieldMap = new Map<string, string>();
  for (const f of fields ?? []) {
    if (!['confirmed', 'corrected'].includes(f.review_status)) continue;
    const v = f.corrected_value ?? f.field_value;
    if (v !== null && v !== '') fieldMap.set(f.field_key, String(v));
  }
  const actor = (role: string, action: string) =>
    (signoffs ?? []).find((s) => s.role === role && s.action === action);

  return (
    <div className="mx-auto max-w-5xl bg-white p-6 text-slate-900 print:p-0">
      <style>{`@media print { header, .no-print { display: none !important } body { background: #fff } @page { size: A4 landscape; margin: 10mm } }`}</style>

      <div className="no-print mb-4 flex items-center justify-between">
        <Link href={`/drawings/${card.drawing_id}/card`} className="text-sm text-brand underline">
          返回工序卡
        </Link>
        <PrintButton />
      </div>

      <div className="border-b-2 border-slate-800 pb-3">
        <div className="flex items-end justify-between">
          <div>
            <h1 className="text-xl font-bold">机械加工工序卡</h1>
            <p className="mt-1 text-sm text-slate-600">
              {drawing?.drawing_no ?? '—'} · {drawing?.part_name ?? '—'}
            </p>
          </div>
          <div className="text-right text-sm">
            <div className="font-mono font-semibold">{card.card_no}</div>
            <div>版本 v{card.card_version}</div>
          </div>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-x-8 gap-y-1 text-sm sm:grid-cols-4">
        <p>材料：{fieldMap.get('material') ?? '—'}</p>
        <p>数量：{fieldMap.get('quantity') ?? '—'}</p>
        <p>图纸版本：{drawing?.drawing_version ?? '—'}</p>
        <p>规则校验：阻断 {card.blocked_count} / 提醒 {card.warn_count}</p>
        <p>表面处理：{fieldMap.get('surface_treatment') ?? '—'}</p>
        <p>热处理：{fieldMap.get('heat_treatment') ?? '—'}</p>
        <p>锁定时间：{card.locked_at ? new Date(card.locked_at).toLocaleString('zh-CN') : '—'}</p>
        <p>批准人：{card.confirmed_by ?? '—'}</p>
      </div>

      <table className="mt-3 w-full border-collapse text-xs">
        <thead>
          <tr className="bg-slate-100">
            <th className="border border-slate-400 px-1 py-1 text-left">工序号</th>
            <th className="border border-slate-400 px-1 py-1 text-left">工序名称 / 内容</th>
            <th className="border border-slate-400 px-1 py-1 text-left">设备 / 夹具 / 刀具 / 量具</th>
            <th className="border border-slate-400 px-1 py-1 text-left">参数</th>
            <th className="border border-slate-400 px-1 py-1 text-left">工时</th>
            <th className="border border-slate-400 px-1 py-1 text-left">检验</th>
          </tr>
        </thead>
        <tbody>
          {(steps ?? []).map((s) => (
            <tr key={s.id}>
              <td className="border border-slate-400 px-1 py-1 font-mono align-top">{s.step_no}</td>
              <td className="border border-slate-400 px-1 py-1 align-top">
                <div className="font-medium">{s.step_name}</div>
                {s.step_content && <div className="text-slate-600">{s.step_content}</div>}
              </td>
              <td className="border border-slate-400 px-1 py-1 align-top">
                <div>设备：{s.equipment ?? '—'}</div>
                <div>夹具：{s.fixture ?? '—'}</div>
                <div>刀具：{s.tool ?? '—'}</div>
                <div>量具：{s.gauge ?? '—'}</div>
              </td>
              <td className="border border-slate-400 px-1 py-1 align-top">
                <div>转速：{s.spindle_rpm ?? '—'} rpm</div>
                <div>进给：{s.feed_rate ?? '—'} mm/r</div>
                <div>切深：{s.cut_depth ?? '—'} mm</div>
                <div>冷却：{s.cooling ?? '—'}</div>
              </td>
              <td className="border border-slate-400 px-1 py-1 align-top">
                <div>单件：{s.unit_time_min ?? '—'} min</div>
                <div>准备：{s.setup_time_min ?? '—'} min</div>
              </td>
              <td className="border border-slate-400 px-1 py-1 align-top">
                <div>{s.inspection_item ?? '—'}</div>
                <div className="text-slate-600">{s.inspection_method ?? ''}</div>
                <div>首件：{s.first_article === null ? '—' : s.first_article ? '是' : '否'}</div>
                <div>巡检：{s.patrol_freq ?? '—'}</div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="mt-6 grid grid-cols-5 gap-4 text-xs">
        {[
          { label: '工艺员', s: actor('author', 'submit') },
          { label: '文控', s: actor('doc_control', 'approve') },
          { label: '工艺审核', s: actor('reviewer', 'approve') },
          { label: '质量审核', s: actor('quality', 'approve') },
          { label: '主管批准', s: actor('approver', 'approve') },
        ].map((x) => (
          <div key={x.label} className="border-t border-slate-500 pt-2">
            <p className="font-medium">{x.label}：{x.s?.actor ?? '—'}</p>
            <p className="mt-1 text-slate-600">
              {x.s ? new Date(x.s.created_at).toLocaleString('zh-CN') : ''}
            </p>
            <p className="mt-6 text-slate-400">签字：________________</p>
          </div>
        ))}
      </div>

      <p className="mt-4 break-all text-[10px] text-slate-400">
        内容哈希（SHA-256）：{card.lock_hash ?? '—'}　|　锁定后任何改动都会导致导出校验失败。
      </p>
    </div>
  );
}
