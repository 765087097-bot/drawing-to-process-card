import Link from 'next/link';
import { supabaseAdmin } from '@/lib/supabase/server';
import ruleMeta from '@/lib/process/rules.json';

export const dynamic = 'force-dynamic';

/**
 * 指标看板：只统计库里真实存在的数据。
 * 每项比率都带分母；没有样本就显示“—”，不拿 0 充当结论。
 */

interface DrawingRow {
  id: string;
  status: string;
  uploaded_at: string;
  avg_confidence: number | null;
}
interface CardRow {
  id: string;
  drawing_id: string;
  card_no: string;
  card_version: number;
  status: string;
  blocked_count: number;
  warn_count: number;
  supersedes_card_id: string | null;
  locked_at: string | null;
  created_at: string;
  rule_check: {
    items?: { ruleCode: string; name: string; status: string; detail?: string }[];
    acks?: { code: string; detail: string; actor: string; reason: string; ackedAt: string }[];
  } | null;
}
interface StepRow {
  card_id: string;
  basis_type: string;
  needs_confirm: boolean;
  equipment: string | null;
  step_status: string;
}
interface SignoffRow {
  card_id: string;
  role: string;
  actor: string;
  action: string;
  created_at: string;
}
interface LogRow {
  provider: string;
  task: string;
  status: string;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  cost_usd: number | null;
  latency_ms: number | null;
}
interface AccuracyRow {
  field_key: string;
  total: number;
  reviewed: number;
  corrected: number;
  accuracy: number | null;
}

const DRAWING_STATUS: Record<string, string> = {
  uploaded: '已上传',
  parsing: '识别中',
  parsed: '待核对',
  reviewing: '核对中',
  reviewed: '已核对',
  card_generated: '已出卡',
  confirmed: '已确认',
  failed: '失败',
};
const CARD_STATUS: Record<string, string> = {
  draft: '改版草稿',
  generating: '生成中',
  generated: 'AI 草稿',
  editing: '编辑中',
  pending_review: '待审核',
  pending_approve: '待批准',
  approved: '已批准',
  locked: '已锁定',
  exported: '已导出',
  rejected: '已驳回',
};
const BASIS_LABEL: Record<string, string> = {
  history: '历史卡',
  field: '图纸字段',
  rule: '规则',
  manual: '人工',
  none: '无依据',
};

function pct(n: number, d: number): string {
  if (!d) return '—';
  return `${((n / d) * 100).toFixed(1)}%（${n}/${d}）`;
}
function num(v: number, digits = 0): string {  return v.toLocaleString('zh-CN', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}
function countBy<T>(rows: T[], key: (r: T) => string): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
  return m;
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-line bg-white p-4">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold tracking-tight">{value}</p>
      {sub && <p className="mt-1 text-xs text-slate-500">{sub}</p>}
    </div>
  );
}

function Section({
  title,
  desc,
  children,
}: {
  title: string;
  desc: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="mt-0.5 text-xs text-slate-500">{desc}</p>
      </div>
      {children}
    </section>
  );
}

function StatusTable({
  data,
  labels,
  total,
}: {
  data: Map<string, number>;
  labels: Record<string, string>;
  total: number;
}) {
  const rows = [...data.entries()].sort((a, b) => b[1] - a[1]);
  if (rows.length === 0) return <p className="text-sm text-slate-400">暂无数据</p>;
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-white">
      <table className="tbl">
        <thead>
          <tr>
            <th>状态</th>
            <th className="w-24">数量</th>
            <th className="w-40">占比（分母 {total}）</th>
            <th>分布</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <td>{labels[k] ?? k}</td>
              <td className="font-mono">{v}</td>
              <td>{pct(v, total)}</td>
              <td>
                <div className="h-2 rounded bg-slate-100">
                  <div
                    className="h-2 rounded bg-brand"
                    style={{ width: `${total ? (v / total) * 100 : 0}%` }}
                  />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function MetricsPage() {
  const db = supabaseAdmin();
  const [drawingsRes, cardsRes, stepsRes, signoffsRes, logsRes, accuracyRes, timingRes] = await Promise.all([
    db.from('drawings').select('id, status, uploaded_at, avg_confidence').limit(2000),
    db
      .from('process_cards')
      .select(
        'id, drawing_id, card_no, card_version, status, blocked_count, warn_count, supersedes_card_id, locked_at, created_at, rule_check'
      )
      .limit(2000),
    db.from('process_steps').select('card_id, basis_type, needs_confirm, equipment, step_status').limit(5000),
    db.from('card_signoffs').select('card_id, role, actor, action, created_at').limit(5000),
    db
      .from('ai_logs')
      .select('provider, task, status, prompt_tokens, completion_tokens, cost_usd, latency_ms')
      .limit(5000),
    db.from('v_field_accuracy').select('*').limit(200),
    // 核对耗时（008 迁移后才有该列）：用单独查询，列不存在时本项报错但页面其余部分照常渲染
    db.from('drawings').select('review_duration_sec').not('review_duration_sec', 'is', null).limit(2000),
  ]);

  const drawings = (drawingsRes.data ?? []) as DrawingRow[];
  const cards = (cardsRes.data ?? []) as CardRow[];
  const steps = (stepsRes.data ?? []) as StepRow[];
  const signoffs = (signoffsRes.data ?? []) as SignoffRow[];
  const logs = (logsRes.data ?? []) as LogRow[];
  const accuracy = (accuracyRes.data ?? []) as AccuracyRow[];
  // 列不存在（未跑 008）时 data 为 null，这里统一降级成空数组
  const timingSecs = ((timingRes.data ?? []) as { review_duration_sec: number }[])
    .map((r) => Number(r.review_duration_sec))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);
  const timingMedian = timingSecs.length ? timingSecs[Math.floor(timingSecs.length / 2)] : null;
  const timingAvg = timingSecs.length
    ? Math.round(timingSecs.reduce((s, n) => s + n, 0) / timingSecs.length)
    : null;

  // ---------- 图纸 ----------
  const drawingByStatus = countBy(drawings, (d) => d.status);
  const reviewedDrawings =
    (drawingByStatus.get('reviewed') ?? 0) +
    (drawingByStatus.get('card_generated') ?? 0) +
    (drawingByStatus.get('confirmed') ?? 0);
  const lowConfidence = drawings.filter(
    (d) => d.avg_confidence !== null && Number(d.avg_confidence) < 0.7
  ).length;

  // ---------- 工序卡 ----------
  const cardByStatus = countBy(cards, (c) => c.status);
  const lockedCards = ['locked', 'exported'].reduce((n, s) => n + (cardByStatus.get(s) ?? 0), 0);
  const revisionCards = cards.filter((c) => c.supersedes_card_id !== null).length;
  const pendingCards =
    (cardByStatus.get('pending_review') ?? 0) + (cardByStatus.get('pending_approve') ?? 0);

  // 每个图纸取最新一版，用于规则统计，避免旧版本重复计数
  const sortedCards = [...cards].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const latestByDrawing = new Map<string, CardRow>();
  for (const c of sortedCards) if (!latestByDrawing.has(c.drawing_id)) latestByDrawing.set(c.drawing_id, c);
  const latestCards = [...latestByDrawing.values()];
  const withRule = latestCards.filter((c) => c.rule_check?.items?.length);
  const cardsWithBlock = withRule.filter((c) => c.blocked_count > 0).length;
  const cardsWithWarn = withRule.filter((c) => c.warn_count > 0).length;
  const blockItems = withRule.reduce((n, c) => n + c.blocked_count, 0);
  const warnItems = withRule.reduce((n, c) => n + c.warn_count, 0);

  const ruleMatrix = ruleMeta.map((r) => ({ ...r, BLOCK: 0, WARN: 0, PASS: 0, SKIP: 0 }));
  for (const c of withRule) {
    for (const it of c.rule_check?.items ?? []) {
      const row = ruleMatrix.find((r) => r.code === it.ruleCode);
      if (row && it.status in row) row[it.status as 'BLOCK' | 'WARN' | 'PASS' | 'SKIP']++;
    }
  }

  // “无法判定”人工确认覆盖：只看当前依据仍有效的确认，依据变了不算
  const skipItems = withRule.flatMap((c) =>
    (c.rule_check?.items ?? [])
      .filter((i) => i.status === 'SKIP')
      .map((i) => ({ card: c, code: i.ruleCode, detail: i.detail ?? '' }))
  );
  const ackedSkips = skipItems.filter((s) =>
    (s.card.rule_check?.acks ?? []).some((a) => a.code === s.code && a.detail === s.detail)
  ).length;

  // ---------- 草稿质量 ----------
  const stepTotal = steps.length;
  const needsConfirm = steps.filter((s) => s.needs_confirm).length;
  const withEquipment = steps.filter((s) => s.equipment && s.equipment.trim()).length;
  const basisCount = countBy(steps, (s) => s.basis_type);
  const stepConfirmed = steps.filter((s) => s.step_status !== 'draft').length;

  // ---------- 签审 ----------
  const submits = signoffs.filter((s) => s.action === 'submit').length;
  const rejects = signoffs.filter((s) => s.action === 'reject').length;
  const reviewerApproves = signoffs.filter((s) => s.role === 'reviewer' && s.action === 'approve').length;
  const approverApproves = signoffs.filter((s) => s.role === 'approver' && s.action === 'approve').length;
  const authorSubmits = signoffs.filter((s) => s.role === 'author' && s.action === 'submit').length;

  const durations: number[] = [];
  for (const c of cards) {
    if (!['locked', 'exported'].includes(c.status) || !c.locked_at) continue;
    const cardSubmits = signoffs
      .filter((s) => s.card_id === c.id && s.action === 'submit')
      .sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
    if (cardSubmits.length === 0) continue;
    const start = new Date(cardSubmits[0].created_at).getTime();
    const end = new Date(c.locked_at).getTime();
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      durations.push((end - start) / 3_600_000);
    }
  }
  const avgDuration = durations.length
    ? durations.reduce((a, b) => a + b, 0) / durations.length
    : null;
  const sortedDurations = [...durations].sort((a, b) => a - b);
  const medianDuration = sortedDurations.length
    ? sortedDurations[Math.floor(sortedDurations.length / 2)]
    : null;

  // 首轮通过：一次提交、零驳回就锁定。分母只算真正走过签审并锁定的卡，
  // 历史导入卡没有签审流水，不能拉进来充数。
  const lockedWithSubmit = cards.filter(
    (c) => ['locked', 'exported'].includes(c.status) && signoffs.some((s) => s.card_id === c.id && s.action === 'submit')
  );
  const firstPass = lockedWithSubmit.filter((c) => {
    const mine = signoffs.filter((s) => s.card_id === c.id);
    return mine.filter((s) => s.action === 'submit').length === 1 && !mine.some((s) => s.action === 'reject');
  }).length;

  // ---------- AI 成本 ----------
  const tokenCalls = logs.filter((l) => l.prompt_tokens !== null || l.completion_tokens !== null);
  const totalTokens = logs.reduce(
    (n, l) => n + (l.prompt_tokens ?? 0) + (l.completion_tokens ?? 0),
    0
  );
  const costed = logs.filter((l) => l.cost_usd !== null);
  const totalCost = costed.reduce((n, l) => n + Number(l.cost_usd ?? 0), 0);
  const errorCalls = logs.filter((l) => l.status !== 'success').length;
  const genLogs = logs.filter((l) => l.task === 'generate' && l.latency_ms !== null);
  const avgGenLatency = genLogs.length
    ? genLogs.reduce((n, l) => n + Number(l.latency_ms), 0) / genLogs.length / 1000
    : null;
  const byTask = new Map<string, { count: number; tokens: number; cost: number }>();
  for (const l of logs) {
    const cur = byTask.get(l.task) ?? { count: 0, tokens: 0, cost: 0 };
    cur.count++;
    cur.tokens += (l.prompt_tokens ?? 0) + (l.completion_tokens ?? 0);
    cur.cost += Number(l.cost_usd ?? 0);
    byTask.set(l.task, cur);
  }
  const byProvider = countBy(logs, (l) => l.provider);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">指标看板</h1>
        <p className="mt-1 text-xs text-slate-500">
          只统计数据库中真实存在的记录。所有比率都标了分母；没有样本显示“—”，不把 0 当成结论。
          本次读取：图纸 {drawings.length} / 工序卡 {cards.length} / 工序 {steps.length} / 签审{' '}
          {signoffs.length} / AI 日志 {logs.length}。
        </p>
      </div>

      {/* 口径声明必须贴在数字上：同一个 90% 可以是"严格召回"也可以是"精确率"，不写清就是误导 */}
      <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-900">
        <p className="font-semibold">本页所有“准确率”的口径</p>
        <p className="mt-1">
          分母 = <b>真值里确实有这一项</b>的字段，抽对才算分子。因此它等价于
          <b>严格召回</b>（漏抽算错、抽错算错），<b>不是</b>精确率——系统多抽出来的字段不进这个分母。
          完整定义、检测率/精确率/F1、以及公差“未评”单列，见 <code>docs/评测口径_v2_指标定义.md</code>；
          离线批量结果用 <code>metrics_v2.py</code> 重算。
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Stat
          label="图纸确认覆盖"
          value={pct(reviewedDrawings, drawings.length)}
          sub={`${reviewedDrawings} 张已核对或已出卡 / 共 ${drawings.length} 张`}
        />
        <Stat
          label="工序卡锁定"
          value={pct(lockedCards, cards.length)}
          sub={`${lockedCards} 张已锁定或已导出 / 共 ${cards.length} 张（含历史卡）`}
        />
        <Stat
          label="签审平均时长"
          value={avgDuration === null ? '—' : `${avgDuration.toFixed(1)} 小时`}
          sub={
            durations.length
              ? `分母 ${durations.length} 张已锁定卡；中位 ${medianDuration?.toFixed(1)} 小时`
              : '还没有完成锁定的卡，无法计算'
          }
        />
        <Stat
          label="平均核对耗时"
          value={timingMedian === null ? '—' : `${Math.floor(timingMedian / 60)} 分 ${timingMedian % 60} 秒`}
          sub={
            timingSecs.length
              ? `中位为上方数值；平均 ${Math.floor((timingAvg ?? 0) / 60)} 分 ${(timingAvg ?? 0) % 60} 秒；样本 ${timingSecs.length} 张`
              : '还没有完成核对的记录（需执行 008 迁移，且有真人点过“完成核对”）'
          }
        />
        <Stat
          label="驳回率"
          value={pct(rejects, submits)}
          sub={`驳回 ${rejects} 次 / 提交 ${submits} 次（分母是提交次数，不是卡数）`}
        />
        <Stat
          label="首轮签审通过"
          value={pct(firstPass, lockedWithSubmit.length)}
          sub={
            lockedWithSubmit.length
              ? `${firstPass} 张一次提交即锁定 / ${lockedWithSubmit.length} 张有签审流水的锁定卡（驳回后重提不算首轮）`
              : '还没有走过签审并锁定的卡，无法计算'
          }
        />
        <Stat
          label="“无法判定”确认覆盖"
          value={pct(ackedSkips, skipItems.length)}
          sub={
            skipItems.length
              ? `${ackedSkips} 项已人工确认 / ${skipItems.length} 项无法判定（按最新版卡）；未确认的不能提交`
              : '当前没有被判定为“无法判定”的规则项'
          }
        />
        <Stat
          label="AI 成本"
          value={costed.length ? `$${totalCost.toFixed(4)}` : '—'}
          sub={
            costed.length
              ? `${costed.length} 次有金额记录 / 共 ${logs.length} 次调用`
              : `共 ${logs.length} 次调用，但都没有金额记录`
          }
        />
        <Stat
          label="平均生成耗时"
          value={avgGenLatency === null ? '—' : `${avgGenLatency.toFixed(1)} 秒`}
          sub={genLogs.length ? `分母 ${genLogs.length} 次 generate 调用` : '没有 generate 耗时记录'}
        />
      </div>

      <Section
        title="图纸处理"
        desc={`共 ${drawings.length} 张；平均置信度低于 0.7 的 ${lowConfidence} 张（分母 ${drawings.length}）`}
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <StatusTable data={drawingByStatus} labels={DRAWING_STATUS} total={drawings.length} />
          <div className="overflow-hidden rounded-lg border border-line bg-white">
            <table className="tbl">
              <thead>
                <tr>
                  <th>字段识别准确率（人工复核口径）</th>
                  <th className="w-20">复核数</th>
                  <th className="w-20">改对数</th>
                  <th className="w-24">准确率</th>
                </tr>
              </thead>
              <tbody>
                {accuracy.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="text-slate-400">
                      还没有人工复核记录
                    </td>
                  </tr>
                ) : (
                  accuracy.map((a) => (
                    <tr key={a.field_key}>
                      <td className="font-mono text-xs">{a.field_key}</td>
                      <td>{a.reviewed}</td>
                      <td>{a.corrected}</td>
                      <td>
                        {a.accuracy === null
                          ? '—'
                          : `${(Number(a.accuracy) * 100).toFixed(1)}%（${a.reviewed - a.corrected}/${a.reviewed}）`}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </Section>

      <Section
        title="工序卡与版本"
        desc={`共 ${cards.length} 张；改版卡 ${revisionCards} 张；签审中 ${pendingCards} 张`}
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <StatusTable data={cardByStatus} labels={CARD_STATUS} total={cards.length} />
          <div className="rounded-lg border border-line bg-white p-4 text-sm">
            <p className="font-medium">当前签审负载</p>
            <ul className="mt-2 space-y-1 text-slate-600">
              <li>待审核：{cardByStatus.get('pending_review') ?? 0} 张</li>
              <li>待批准：{cardByStatus.get('pending_approve') ?? 0} 张</li>
              <li>已驳回待修改：{cardByStatus.get('rejected') ?? 0} 张</li>
              <li>已锁定/已导出：{lockedCards} 张</li>
            </ul>
            <p className="mt-3 text-xs text-slate-500">
              签审记录：提交 {authorSubmits} 次、审核通过 {reviewerApproves} 次、主管批准{' '}
              {approverApproves} 次、驳回 {rejects} 次。
            </p>
          </div>
        </div>
      </Section>

      <Section
        title="草稿质量"
        desc={`分母为全部 ${stepTotal} 道工序（含历史卡）；不能把“有依据”说成“已验证”`}
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <Stat label="有依据工序" value={pct(stepTotal - needsConfirm, stepTotal)} sub="依据可追溯到字段/历史卡/规则" />
          <Stat label="待工艺员确认" value={pct(needsConfirm, stepTotal)} sub={`${needsConfirm} 道无依据或依据为空`} />
          <Stat label="已指定设备" value={pct(withEquipment, stepTotal)} sub={`${withEquipment} 道填写了设备/外协`} />
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <StatusTable data={basisCount} labels={BASIS_LABEL} total={stepTotal} />
          <div className="rounded-lg border border-line bg-white p-4 text-sm">
            <p className="font-medium">人工确认进度</p>
            <p className="mt-2 text-slate-600">
              已确认/已修改 {stepConfirmed} / {stepTotal}（{pct(stepConfirmed, stepTotal)}）
            </p>
            <div className="mt-2 h-2 rounded bg-slate-100">
              <div
                className="h-2 rounded bg-emerald-500"
                style={{ width: `${stepTotal ? (stepConfirmed / stepTotal) * 100 : 0}%` }}
              />
            </div>
            <p className="mt-3 text-xs text-slate-500">
              注意：历史导入卡默认按已确认统计，新生成草稿只有人工点过“确认”才计入。
            </p>
          </div>
        </div>
      </Section>

      <Section
        title="规则校验 R01–R20"
        desc={`按每张图纸的最新版本统计，共 ${latestCards.length} 张；有校验结果的 ${withRule.length} 张（分母）`}
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <Stat label="有阻断的卡" value={pct(cardsWithBlock, withRule.length)} sub={`阻断项合计 ${blockItems}`} />
          <Stat label="有提醒的卡" value={pct(cardsWithWarn, withRule.length)} sub={`提醒项合计 ${warnItems}`} />
          <Stat label="未跑过校验" value={String(latestCards.length - withRule.length)} sub="不计入通过率，也不当作通过" />
        </div>
        <div className="overflow-hidden rounded-lg border border-line bg-white">
          <table className="tbl text-xs">
            <thead>
              <tr>
                <th className="w-16">编号</th>
                <th>规则</th>
                <th className="w-16">级别</th>
                <th className="w-16">阻断</th>
                <th className="w-16">提醒</th>
                <th className="w-16">通过</th>
                <th className="w-20">无法判定</th>
              </tr>
            </thead>
            <tbody>
              {ruleMatrix.map((r) => (
                <tr key={r.code}>
                  <td className="font-mono">{r.code}</td>
                  <td>{r.name}</td>
                  <td>{r.severity === 'block' ? '阻断' : '提醒'}</td>
                  <td className={r.BLOCK ? 'font-semibold text-rose-700' : 'text-slate-400'}>{r.BLOCK}</td>
                  <td className={r.WARN ? 'font-semibold text-amber-700' : 'text-slate-400'}>{r.WARN}</td>
                  <td className="text-slate-600">{r.PASS}</td>
                  <td className="text-slate-400">{r.SKIP}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section
        title="AI 调用与成本"
        desc={`共 ${logs.length} 次调用；成功 ${logs.length - errorCalls}、失败/限流 ${errorCalls}；有 token 记录 ${tokenCalls.length} 次`}
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <Stat label="Token 总量" value={tokenCalls.length ? num(totalTokens) : '—'} sub={`分母 ${tokenCalls.length} 次有 token 的调用`} />
          <Stat label="累计成本" value={costed.length ? `$${totalCost.toFixed(4)}` : '—'} sub={`分母 ${costed.length} 次有金额的调用`} />
          <Stat label="失败/限流" value={pct(errorCalls, logs.length)} sub="分母为全部调用次数" />
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="overflow-hidden rounded-lg border border-line bg-white">
            <table className="tbl">
              <thead>
                <tr>
                  <th>任务</th>
                  <th className="w-20">调用数</th>
                  <th className="w-24">Tokens</th>
                  <th className="w-24">成本</th>
                </tr>
              </thead>
              <tbody>
                {[...byTask.entries()].map(([task, v]) => (
                  <tr key={task}>
                    <td>{task}</td>
                    <td>{v.count}</td>
                    <td>{v.tokens ? num(v.tokens) : '—'}</td>
                    <td>{v.cost ? `$${v.cost.toFixed(4)}` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="rounded-lg border border-line bg-white p-4 text-sm">
            <p className="font-medium">服务商分布</p>
            <ul className="mt-2 space-y-1 text-slate-600">
              {[...byProvider.entries()].map(([p, n]) => (
                <li key={p}>
                  {p}：{n} 次（{pct(n, logs.length)}）
                </li>
              ))}
              {byProvider.size === 0 && <li className="text-slate-400">暂无调用</li>}
            </ul>
            <p className="mt-3 text-xs text-slate-500">
              成本只统计有 cost_usd 的记录；embedding 等未计价调用不会按 0 计入平均值。
            </p>
          </div>
        </div>
      </Section>

      <p className="pb-4 text-xs text-slate-400">
        数据来源：drawings / process_cards / process_steps / card_signoffs / ai_logs / v_field_accuracy。
        统计为实时查询；单次读取受 PostgREST max-rows 限制，超过上限时本页数字只代表已读取部分。
      </p>
    </div>
  );
}
