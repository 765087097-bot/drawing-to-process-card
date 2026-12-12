import Link from 'next/link';
import { notFound } from 'next/navigation';
import GenerateButton from '@/components/GenerateButton';
import ValidateButton from '@/components/ValidateButton';
import StepsTable from '@/components/StepsTable';
import { referenceForSteps } from '@/lib/process/card-reference.mjs';
import { loadEquipment } from '@/lib/process/equipment-ledger.mjs';
import SignoffPanel from '@/components/SignoffPanel';
import RuleAckPanel from '@/components/RuleAckPanel';
import { supabaseAdmin } from '@/lib/supabase/server';
import { currentRole, currentUser } from '@/lib/env';
import { PERMS } from '@/lib/auth/roles';
import { fieldSetHash, type FingerprintField } from '@/lib/process/field-set';

export const dynamic = 'force-dynamic';

const CARD_STATUS: Record<string, string> = {
  draft: '改版草稿（待工艺员确认）',
  generating: '生成中',
  generated: 'AI 草稿（待工艺员确认）',
  editing: '编辑中（待提交）',
  pending_doc: '待文控（图纸/版本）',
  pending_review: '待工艺审核',
  pending_quality: '待质量审核',
  pending_approve: '待主管批准',
  approved: '已批准',
  locked: '已锁定（可下发）',
  exported: '已导出',
  rejected: '已驳回',
};

const RULE_STATUS: Record<string, { text: string; cls: string }> = {
  BLOCK: { text: '阻断', cls: 'bg-rose-50 text-rose-700' },
  WARN: { text: '提醒', cls: 'bg-amber-50 text-amber-700' },
  PASS: { text: '通过', cls: 'bg-emerald-50 text-emerald-700' },
  SKIP: { text: '无法判定', cls: 'bg-slate-100 text-slate-500' },
};

interface DrawingRow {
  id: string;
  drawing_no: string | null;
  part_name: string | null;
  status: string;
  file_name: string;
}

interface CardRow {
  id: string;
  card_no: string;
  card_version: number;
  status: string;
  signoff_scheme?: string | null;
  model_used: string | null;
  created_by: string;
  created_at: string;
  generated_by_ai: boolean;
  similar_cases: {
    method?: string;
    note?: string;
    cases?: {
      card_no: string;
      drawing_no: string | null;
      similarity: number;
      quality?: 'high' | 'medium' | 'low';
    }[];
  } | null;
  rule_check: {
    blocked: number;
    warned: number;
    passed: number;
    skipped: number;
    checkedAt: string;
    field_set_hash?: string | null;
    items: {
      ruleCode: string;
      name: string;
      severity: string;
      status: string;
      detail: string;
      hint: string;
      source: string;
    }[];
    acks?: {
      code: string;
      actor: string;
      reason: string;
      ackedAt: string;
      detail: string;
    }[];
  } | null;
  blocked_count: number;
  warn_count: number;
  lock_hash: string | null;
  locked_at: string | null;
  confirmed_by: string | null;
  confirmed_at: string | null;
  supersedes_card_id: string | null;
  change_reason: string | null;
}

interface VersionRow {
  id: string;
  card_no: string;
  card_version: number;
  status: string;
  created_at: string;
  change_reason: string | null;
}

interface SignoffRow {
  id: string;
  role: string;
  actor: string;
  action: string;
  comment: string | null;
  created_at: string;
}

interface StepRow {
  id: string;
  seq: number;
  step_no: string;
  step_name: string;
  step_content: string | null;
  equipment: string | null;
  fixture: string | null;
  tool: string | null;
  gauge: string | null;
  spindle_rpm: number | null;
  feed_rate: number | null;
  cut_depth: number | null;
  cooling: string | null;
  unit_time_min: number | null;
  setup_time_min: number | null;
  inspection_item: string | null;
  inspection_method: string | null;
  first_article: boolean | null;
  patrol_freq: string | null;
  basis_type: string;
  basis: string | null;
  needs_confirm: boolean;
  step_status: string;
}

export default async function CardPage({ params }: { params: { id: string } }) {
  const db = supabaseAdmin();

  // 三次读取互不依赖，并发发出去，省掉两轮云端往返
  const [drawingRes, cardsRes, versionsRes, fieldsRes] = await Promise.all([
    db
      .from('drawings')
      .select('id, drawing_no, part_name, status, file_name')
      .eq('id', params.id)
      .maybeSingle<DrawingRow>(),
    db
      .from('process_cards')
      .select(
        'id, card_no, card_version, status, signoff_scheme, model_used, created_by, created_at, generated_by_ai, similar_cases, rule_check, blocked_count, warn_count, lock_hash, locked_at, confirmed_by, confirmed_at, supersedes_card_id, change_reason'
      )
      .eq('drawing_id', params.id)
      .order('created_at', { ascending: false })
      .limit(1),
    db
      .from('process_cards')
      .select('id, card_no, card_version, status, created_at, change_reason')
      .eq('drawing_id', params.id)
      .order('card_version', { ascending: false }),
    db
      .from('drawing_fields')
      .select('field_key, field_value, corrected_value, value_num, tol_upper, tol_lower, unit, review_status')
      .eq('drawing_id', params.id),
  ]);

  const { data: d, error: dErr } = drawingRes;
  if (dErr) {
    return (
      <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
        读取图纸失败：{dErr.message}
      </div>
    );
  }
  if (!d) notFound();

  const { data: cards, error: cErr } = cardsRes;
  if (cErr) {
    return (
      <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
        读取工序卡失败：{cErr.message}
      </div>
    );
  }
  const card = (cards?.[0] ?? null) as CardRow | null;

  let steps: StepRow[] = [];
  let signoffs: SignoffRow[] = [];
  if (card) {
    const [stepsRes, signoffsRes] = await Promise.all([
      db
        .from('process_steps')
        .select(
          'id, seq, step_no, step_name, step_content, equipment, fixture, tool, gauge, spindle_rpm, feed_rate, cut_depth, cooling, unit_time_min, setup_time_min, inspection_item, inspection_method, first_article, patrol_freq, basis_type, basis, needs_confirm, step_status'
        )
        .eq('card_id', card.id)
        .order('seq'),
      db
        .from('card_signoffs')
        .select('id, role, actor, action, comment, created_at')
        .eq('card_id', card.id)
        .order('created_at', { ascending: false }),
    ]);
    steps = (stepsRes.data ?? []) as StepRow[];
    signoffs = (signoffsRes.data ?? []) as SignoffRow[];
  }

  const versions = (versionsRes.data ?? []) as VersionRow[];

  // 卡上记录的字段指纹 ≠ 当前字段指纹 → 卡已过期（旧卡没有指纹，同样视为过期）
  const currentHash = fieldSetHash((fieldsRes.data ?? []) as FingerprintField[]);
  const stale = !!card && (card.rule_check?.field_set_hash ?? null) !== currentHash;

  const canGenerate = d.status === 'reviewed' || d.status === 'card_generated';
  const needsConfirm = steps.filter((s) => s.needs_confirm).length;
  const withBasis = steps.filter((s) => !s.needs_confirm).length;
  const unconfirmedSteps = steps.filter((s) => s.step_status === 'draft').length;
  const editable = ['draft', 'generated', 'editing', 'rejected'].includes(card?.status ?? '');
  // “无法判定”的确认状态：只有 detail 与当前规则依据一致才算有效
  const ackList = card?.rule_check?.acks ?? [];
  const skipRows = (card?.rule_check?.items ?? [])
    .filter((i) => i.status === 'SKIP')
    .map((i) => {
      const a = ackList.find((x) => x.code === i.ruleCode && x.detail === i.detail);
      return {
        code: i.ruleCode,
        name: i.name,
        detail: i.detail,
        hint: i.hint,
        ack: a ? { actor: a.actor, reason: a.reason, ackedAt: a.ackedAt } : null,
      };
    });
  const unackedSkips = skipRows.filter((s) => !s.ack).length;
  const supersedes = card?.supersedes_card_id
    ? versions.find((v) => v.id === card.supersedes_card_id) ?? null
    : null;

  // 灰字参考值：只用已确认字段反推的几何 + 工序自身参数算，算不了就写缺什么（不落库、不进签审）
  // 设备台账（额定装炉量/槽体面积/挂具挂位）作为唯一的外部输入，未填时热处理与发黑仍返回「缺参数」
  const equipment = loadEquipment();
  const refOf = card
    ? referenceForSteps(steps, (fieldsRes.data ?? []) as unknown[], equipment)
    : { geo: null, byStep: {} };
  const refGeoWarnings = refOf.geo?.warnings ?? [];

  return (
    <div className="space-y-4">
      <div>
        <Link href="/" className="text-xs text-brand hover:underline">
          ← 回工作台
        </Link>
        <h1 className="mt-1 text-xl font-semibold">
          {d.drawing_no ?? d.file_name}
          <span className="ml-2 text-sm font-normal text-slate-500">{d.part_name ?? ''}</span>
        </h1>
        <p className="mt-1 text-xs text-slate-500">
          {d.file_name} · 图纸状态 {d.status} ·{' '}
          <Link href={`/drawings/${d.id}/review`} className="text-brand hover:underline">
            查看图纸核对页
          </Link>
          {' · '}
          <Link href={`/drawings/${d.id}/clarify`} className="text-brand hover:underline">
            客户澄清清单
          </Link>
          {card && (
            <>
              {' · '}
              <Link
                href={`/?cardId=${card.id}&drawingId=${d.id}#chat`}
                className="text-brand hover:underline"
              >
                问问这张卡
              </Link>
            </>
          )}
        </p>
      </div>

      {!card && (
        <div className="rounded-lg border border-line bg-white p-6">
          <h2 className="text-base font-semibold">还没有工序卡草稿</h2>
          <p className="mt-2 text-sm text-slate-600">
            {canGenerate
              ? '字段已核对完成。点击下面的按钮，AI 会检索相似历史卡并生成草稿；每道工序都会标注依据，没有依据的工序会被强制标成待确认。'
              : '需要先在核对页把所有字段确认完（图纸状态变为 reviewed），才能生成工序卡。'}
          </p>
          <div className="mt-4">
            {canGenerate ? (
              <GenerateButton drawingId={d.id} />
            ) : (
              <Link href={`/drawings/${d.id}/review`} className="text-sm text-brand hover:underline">
                去核对字段 →
              </Link>
            )}
          </div>
        </div>
      )}

      {card && (
        <>
          {stale && (
            <div className="rounded-lg border border-rose-300 bg-rose-50 p-4 text-rose-900">
              <p className="text-sm font-semibold">此卡已过期：生成后字段发生过变化</p>
              <p className="mt-1 text-xs leading-relaxed">
                工序卡是字段的派生结果。本卡没有记录生成时的字段版本，或字段在生成后被修改，当前工序可能已与图纸不符。
                为避免拿旧工艺去签审，本页已冻结提交、审核与批准入口。
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
                <Link href={`/drawings/${d.id}/review`} className="text-brand hover:underline">
                  回核对页确认字段 →
                </Link>
                {editable && <GenerateButton drawingId={d.id} label="按当前字段重新生成" />}
              </div>
            </div>
          )}

          <div className="rounded-lg border border-line bg-white p-4">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-base font-semibold">{card.card_no}</span>
              <span className="tag bg-slate-100 text-slate-700">v{card.card_version}</span>
              <span className="tag bg-amber-50 text-amber-700">
                {CARD_STATUS[card.status] ?? card.status}
              </span>
              <span className="text-xs text-slate-500">
                {card.generated_by_ai ? `AI 生成 · ${card.model_used ?? '—'}` : `来源：${card.model_used ?? '人工'}`}
              </span>
              <span className="text-xs text-slate-500">
                创建人 {card.created_by} · {new Date(card.created_at).toLocaleString('zh-CN')}
              </span>
            </div>

            <div className="mt-3 grid gap-2 text-xs text-slate-600 sm:grid-cols-3">
              <p>
                工序 <span className="font-medium text-ink">{steps.length}</span> 道，有依据{' '}
                <span className="font-medium text-emerald-700">{withBasis}</span> 道，待确认{' '}
                <span className="font-medium text-rose-600">{needsConfirm}</span> 道
              </p>
              <p>
                参考历史卡 {card.similar_cases?.cases?.length ?? 0} 张
                {card.similar_cases?.method ? ` · ${card.similar_cases.method === 'vector' ? '向量检索' : '结构化检索'}` : ''}
              </p>
              <p>依据口径：历史卡 / 图纸字段；无依据 → 强制人工确认</p>
            </div>

            {card.similar_cases?.note && (
              <p className="mt-2 rounded bg-slate-50 px-2 py-1 text-xs text-slate-600">
                {card.similar_cases.note}
                {card.similar_cases.cases && card.similar_cases.cases.length > 0 && (
                  <span className="ml-2">
                    {card.similar_cases.cases
                      .map(
                        (c) =>
                          `${c.card_no}（${c.similarity.toFixed(2)}${
                            c.quality === 'high'
                              ? '，高相似'
                              : c.quality === 'medium'
                                ? '，中相似不继承参数'
                                : c.quality === 'low'
                                  ? '，低相似仅参考顺序'
                                  : ''
                          }）`
                      )
                      .join('、')}
                  </span>
                )}
              </p>
            )}
          </div>

          <div className="rounded-lg border border-line bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold">规则校验 R01–R20</h2>
              {editable && !stale && <ValidateButton cardId={card.id} />}
            </div>

            {!card.rule_check || !card.rule_check.items ? (
              <p className="mt-2 text-sm text-slate-600">
                还没有校验结果。生成时会自动跑一次；修改字段或工序后可点上方按钮复检。
              </p>
            ) : (
              <>
                <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                  <span className="tag bg-rose-50 text-rose-700">阻断 {card.rule_check.blocked}</span>
                  <span className="tag bg-amber-50 text-amber-700">提醒 {card.rule_check.warned}</span>
                  <span className="tag bg-emerald-50 text-emerald-700">通过 {card.rule_check.passed}</span>
                  <span className="tag bg-slate-100 text-slate-500">
                    无法判定 {card.rule_check.skipped}
                    {card.rule_check.skipped > 0 ? `（已确认 ${skipRows.length - unackedSkips}）` : ''}
                  </span>
                  <span className="text-slate-400">
                    {new Date(card.rule_check.checkedAt).toLocaleString('zh-CN')} · 规则版本 1.0
                  </span>
                </div>

                {card.rule_check.blocked > 0 && (
                  <p className="mt-2 rounded border border-rose-200 bg-rose-50 px-2 py-1.5 text-xs text-rose-800">
                    存在 {card.rule_check.blocked} 项阻断，草稿不能进入签审；请先按提示补齐或改派。
                  </p>
                )}
                <p className="mt-2 text-xs text-slate-500">
                  “无法判定”表示系统缺少对应数据源（PDM 版本、GD&amp;T、孔系、DPI、数量等），既不算通过也不算出错，需人工确认。
                </p>

                <details className="mt-3" open={card.rule_check.blocked > 0}>
                  <summary className="cursor-pointer text-xs text-slate-600">查看 18 条规则明细</summary>
                  <ul className="mt-2 space-y-1">
                    {card.rule_check.items.map((it) => {
                      const st = RULE_STATUS[it.status] ?? RULE_STATUS.SKIP;
                      return (
                        <li
                          key={it.ruleCode}
                          className="flex flex-wrap items-start gap-2 border-t border-line py-1.5 text-xs"
                        >
                          <span className={`tag ${st.cls}`}>{st.text}</span>
                          <span className="font-mono text-slate-400">{it.ruleCode}</span>
                          <span className="font-medium text-slate-700">{it.name}</span>
                          <span className="min-w-0 flex-1 text-slate-600">{it.detail}</span>
                          {(it.status === 'BLOCK' || it.status === 'WARN') && (
                            <span className="w-full text-slate-400 sm:w-auto">建议：{it.hint}</span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </details>

                {editable && skipRows.length > 0 && (
                  <RuleAckPanel
                    cardId={card.id}
                    drawingNo={d.drawing_no}
                    skips={skipRows}
                    actorDefault={currentUser()}
                  />
                )}
              </>
            )}
          </div>

          {stale ? (
            <div className="rounded-lg border border-line bg-slate-50 p-4 text-xs text-slate-600">
              此卡已过期，提交/审核/批准入口已冻结。请先回核对页确认字段，再按当前字段重新生成工序卡。
            </div>
          ) : (
            <SignoffPanel
              cardId={card.id}
              cardNo={card.card_no}
              cardVersion={card.card_version}
              status={card.status}
              actorDefault={currentUser()}
              signoffs={signoffs}
              blockedCount={card.blocked_count}
              totalSteps={steps.length}
              unconfirmedSteps={unconfirmedSteps}
              unackedSkips={unackedSkips}
              lockHash={card.lock_hash}
              lockedAt={card.locked_at}
              confirmedBy={card.confirmed_by}
              supersedes={
                supersedes
                  ? { card_no: supersedes.card_no, card_version: supersedes.card_version }
                  : null
              }
              changeReason={card.change_reason}
              scheme={card.signoff_scheme === 'three_level' ? 'three_level' : 'four_level'}
              perms={PERMS[currentRole()] as unknown as Record<string, boolean>}
            />
          )}

          {refGeoWarnings.length > 0 && (
            <div className="rounded-lg border border-line bg-slate-50 p-3 text-xs text-slate-600">
              <p className="font-medium text-slate-700">灰字参考值的几何依据（由字段反推，仅供参照）</p>
              <ul className="mt-1 space-y-0.5">
                {refGeoWarnings.map((w) => (
                  <li key={w}>· {w}</li>
                ))}
              </ul>
              <p className="mt-1">
                反推口径：φ 取直径（φ&lt;1 视为形位公差）、裸数字取厚度、C 取倒角。参考值一律按「单走刀」
                计算，不是定额，也不会写进 <code>unit_time_min</code>。
              </p>
            </div>
          )}

          {!equipment.heatReady || !equipment.surfaceReady ? (
            <div className="rounded-lg border border-line bg-slate-50 p-3 text-xs text-slate-600">
              <p className="font-medium text-slate-700">设备台账未填全，炉批与槽批参考值只能显示「缺参数」</p>
              <p className="mt-1">
                缺：{equipment.missing.length ? equipment.missing.join('、') : '—'}。这三项只能由设备铭牌、炉膛实测和挂具图纸给，
                Agent 不估。填 <code>web/data/设备台账.json</code> 后重新部署一次生效（不在页面上改，避免同一批卡两次算出不同值）。
                热处理还需要外协给的炉时（装炉工艺卡），没有炉时同样不出数。
              </p>
            </div>
          ) : null}

          <StepsTable cardId={card.id} steps={steps} editable={editable} refs={refOf.byStep} />

          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            <p className="font-medium">这是 AI 草稿，不是可执行工艺文件。</p>
            <p className="mt-1">
              有依据只说明“这句话能追溯到图纸字段或历史卡”，不代表工序参数、设备、工时已经过工艺验证。
              工艺员需在工序表逐条确认后提交，经文控、工艺、质量、主管四关签字并锁定，才可下发。
            </p>
          </div>

          <div className="rounded-lg border border-line bg-white p-4">
            <h2 className="text-base font-semibold">版本记录</h2>
            <p className="mt-1 text-xs text-slate-500">
              版本号不进卡号；改版会新建下一版，旧版保持锁定，生产可追溯“当时那批货用的是哪一版”。
            </p>
            <ul className="mt-2 space-y-1 text-xs">
              {versions.map((v) => {
                const cls = ['locked', 'exported'].includes(v.status)
                  ? 'bg-emerald-50 text-emerald-700'
                  : v.status === 'rejected'
                    ? 'bg-rose-50 text-rose-700'
                    : ['pending_doc', 'pending_review', 'pending_quality', 'pending_approve'].includes(v.status)
                      ? 'bg-amber-50 text-amber-700'
                      : 'bg-slate-100 text-slate-600';
                return (
                  <li key={v.id} className="flex flex-wrap items-center gap-2 border-t border-line py-1.5">
                    <span className="font-mono font-medium">v{v.card_version}</span>
                    <span className={`tag ${cls}`}>{CARD_STATUS[v.status] ?? v.status}</span>
                    {v.id === card.id && <span className="tag bg-brand-soft text-brand">当前查看</span>}
                    <span className="text-slate-400">
                      {new Date(v.created_at).toLocaleString('zh-CN')}
                    </span>
                    {v.change_reason && (
                      <span className="w-full text-slate-600">改版原因：{v.change_reason}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>

          {canGenerate && card.status === 'generated' && (
            <div className="rounded-lg border border-line bg-white p-4">
              <p className="text-sm text-slate-600">对结果不满意可以重新生成；旧草稿会被覆盖，已锁定/已审批的卡不会。</p>
              <div className="mt-2">
                <GenerateButton drawingId={d.id} label="重新生成草稿" />
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
