import Link from 'next/link';
import { notFound } from 'next/navigation';
import { supabaseAdmin } from '@/lib/supabase/server';
import { buildClarifications, clarificationsToText } from '@/lib/process/clarify';
import type { RuleItem } from '@/lib/process/rules';
import ClarifyActions from '@/components/ClarifyActions';

export const dynamic = 'force-dynamic';

/**
 * 客户澄清清单：把“规则判不了/图纸没写”的项，变成可以直接发出去的问题。
 * 客户项和内部待办分开，避免把“我们没接 PDM”这种内部问题发给客户。
 */

const STATUS: Record<string, { text: string; cls: string }> = {
  BLOCK: { text: '阻断', cls: 'bg-rose-50 text-rose-700' },
  WARN: { text: '提醒', cls: 'bg-amber-50 text-amber-700' },
  SKIP: { text: '无法判定', cls: 'bg-slate-100 text-slate-500' },
};

interface DrawingRow {
  id: string;
  drawing_no: string | null;
  part_name: string | null;
  file_name: string;
  status: string;
}

interface CardRow {
  id: string;
  card_no: string;
  card_version: number;
  status: string;
  rule_check: { items?: RuleItem[]; checkedAt?: string } | null;
}

export default async function ClarifyPage({ params }: { params: { id: string } }) {
  const db = supabaseAdmin();

  const { data: d, error: dErr } = await db
    .from('drawings')
    .select('id, drawing_no, part_name, file_name, status')
    .eq('id', params.id)
    .maybeSingle<DrawingRow>();
  if (dErr) {
    return <p className="rounded border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">读取图纸失败：{dErr.message}</p>;
  }
  if (!d) notFound();

  const { data: cards } = await db
    .from('process_cards')
    .select('id, card_no, card_version, status, rule_check')
    .eq('drawing_id', d.id)
    .order('created_at', { ascending: false })
    .limit(1);
  const card = (cards?.[0] ?? null) as CardRow | null;
  const items = card?.rule_check?.items ?? [];
  const questions = buildClarifications(items);
  const customer = questions.filter((q) => q.audience === 'customer');
  const internal = questions.filter((q) => q.audience === 'internal');
  const text = clarificationsToText(customer, internal, d.drawing_no);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link href={`/drawings/${d.id}/card`} className="text-xs text-brand hover:underline print:hidden">
            ← 回工序卡
          </Link>
          <h1 className="mt-1 text-xl font-semibold">
            客户澄清清单
            <span className="ml-2 text-sm font-normal text-slate-500">
              {d.drawing_no ?? d.file_name} {d.part_name ?? ''}
            </span>
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            {card
              ? `依据 ${card.card_no} v${card.card_version} 的规则校验（${card.rule_check?.checkedAt ? new Date(card.rule_check.checkedAt).toLocaleString('zh-CN') : '—'}）`
              : '还没有工序卡与规则校验结果'}
          </p>
        </div>
        {questions.length > 0 && <ClarifyActions text={text} />}
      </div>

      {!card?.rule_check ? (
        <div className="rounded-lg border border-line bg-white p-6 text-sm text-slate-600">
          还没有规则校验结果，无法生成澄清清单。先到工序卡页生成草稿或运行一次规则校验。
          <div className="mt-3">
            <Link href={`/drawings/${d.id}/card`} className="text-brand hover:underline">
              去工序卡页 →
            </Link>
          </div>
        </div>
      ) : questions.length === 0 ? (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
          当前规则结果里没有需要向客户澄清或内部跟进的项。注意：这只代表 R01–R20 有数据源判断的部分没问题，
          不代表图纸全部尺寸都已验证。
        </div>
      ) : (
        <>
          <section className="space-y-2">
            <h2 className="text-base font-semibold">需向客户确认（{customer.length}）</h2>
            <p className="text-xs text-slate-500">
              这些问题直接对应图纸信息缺失；点击右上角“复制全部”可粘贴到邮件或聊天。
            </p>
            {customer.length === 0 ? (
              <p className="rounded border border-line bg-white p-3 text-sm text-slate-400">无</p>
            ) : (
              <ol className="space-y-2">
                {customer.map((q) => {
                  const st = STATUS[q.status] ?? STATUS.SKIP;
                  return (
                    <li key={q.code} className="rounded-lg border border-line bg-white p-3">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className={`tag ${st.cls}`}>{st.text}</span>
                        <span className="font-mono text-slate-400">{q.code}</span>
                        <span className="font-medium text-slate-700">{q.name}</span>
                      </div>
                      <p className="mt-1.5 text-sm text-ink">{q.question}</p>
                      <p className="mt-1 text-xs text-slate-500">依据：{q.why}</p>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>

          <section className="space-y-2">
            <h2 className="text-base font-semibold">内部待办（{internal.length}）</h2>
            <p className="text-xs text-slate-500">这些不是客户问题，是我们自己的数据/工序需要补齐，不要混进对客户的清单。</p>
            {internal.length === 0 ? (
              <p className="rounded border border-line bg-white p-3 text-sm text-slate-400">无</p>
            ) : (
              <ol className="space-y-2">
                {internal.map((q) => {
                  const st = STATUS[q.status] ?? STATUS.SKIP;
                  return (
                    <li key={q.code} className="rounded-lg border border-line bg-white p-3">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className={`tag ${st.cls}`}>{st.text}</span>
                        <span className="font-mono text-slate-400">{q.code}</span>
                        <span className="font-medium text-slate-700">{q.name}</span>
                      </div>
                      <p className="mt-1.5 text-sm text-ink">{q.question}</p>
                      <p className="mt-1 text-xs text-slate-500">依据：{q.why}</p>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>

          <p className="rounded border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            清单由规则结果自动翻译，只覆盖 R01–R20 能识别的问题；图纸上未被规则覆盖的尺寸/特征仍需人工读图核对。
          </p>
        </>
      )}
    </div>
  );
}
