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
  modified_by: string | null;
}
interface FieldRow {
  field_key: string;
  review_status: string;
  reviewed_by: string | null;
  confidence: number | null;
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
/** 标准中位：偶数样本取两数均值，不用 floor(n/2) 取上中位 */
function medianOf(values: number[]): number | null {
  if (values.length === 0) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}
function secText(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return '—';
  if (sec < 60) return `${sec.toFixed(0)} 秒`;
  if (sec < 3600) return `${Math.floor(sec / 60)} 分 ${Math.round(sec % 60)} 秒`;
  return `${(sec / 3600).toFixed(1)} 小时`;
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
  const [drawingsRes, cardsRes, stepsRes, signoffsRes, logsRes, accuracyRes, timingRes, fieldsRes] = await Promise.all([
    db.from('drawings').select('id, status, uploaded_at, avg_confidence').limit(2000),
    db
      .from('process_cards')
      .select(
        'id, drawing_id, card_no, card_version, status, blocked_count, warn_count, supersedes_card_id, locked_at, created_at, rule_check'
      )
      .limit(2000),
    db.from('process_steps').select('card_id, basis_type, needs_confirm, equipment, step_status, modified_by').limit(5000),
    db.from('card_signoffs').select('card_id, role, actor, action, created_at').limit(5000),
    db
      .from('ai_logs')
      .select('provider, task, status, prompt_tokens, completion_tokens, cost_usd, latency_ms')
      .limit(5000),
    db.from('v_field_accuracy').select('*').limit(200),
    // 核对耗时（008 迁移后才有该列）：用单独查询，列不存在时本项报错但页面其余部分照常渲染
    db.from('drawings').select('review_duration_sec').not('review_duration_sec', 'is', null).limit(2000),
    // 字段复核来源：用来判断“确认/改值”到底是人做的还是种子灌的
    db.from('drawing_fields').select('field_key, review_status, reviewed_by, confidence').limit(20000),
  ]);

  const drawings = (drawingsRes.data ?? []) as DrawingRow[];
  const cards = (cardsRes.data ?? []) as CardRow[];
  const steps = (stepsRes.data ?? []) as StepRow[];
  const signoffs = (signoffsRes.data ?? []) as SignoffRow[];
  const logs = (logsRes.data ?? []) as LogRow[];
  const accuracy = (accuracyRes.data ?? []) as AccuracyRow[];
  const fieldRows = (fieldsRes.data ?? []) as FieldRow[];
  // 列不存在（未跑 008）时 data 为 null，这里统一降级成空数组
  const timingColMissing = Boolean(timingRes.error);
  const timingSecs = ((timingRes.data ?? []) as { review_duration_sec: number }[])
    .map((r) => Number(r.review_duration_sec))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);
  const timingMedian = medianOf(timingSecs);
  const timingAvg = timingSecs.length
    ? Math.round(timingSecs.reduce((s, n) => s + n, 0) / timingSecs.length)
    : null;

  // ---------- 图纸 ----------
  const drawingByStatus = countBy(drawings, (d) => d.status);
  const reviewedDrawings =
    (drawingByStatus.get('reviewed') ?? 0) +
    (drawingByStatus.get('card_generated') ?? 0) +
    (drawingByStatus.get('confirmed') ?? 0);
  // 置信度：只有真的跑过 OCR 的图纸才有值；truth-import 进来的图纸 avg_confidence 全是 null
  const confRows = drawings.filter((d) => d.avg_confidence !== null);
  const lowConfidence = confRows.filter((d) => Number(d.avg_confidence) < 0.7).length;

  // ---------- 字段复核来源：谁把字段改成 confirmed 的 ----------
  const fieldByReviewer = countBy(fieldRows, (f) => f.reviewed_by ?? '未记录');
  const fieldWithConfidence = fieldRows.filter((f) => f.confidence !== null).length;
  const humanReviewedFields = fieldRows.filter(
    (f) => f.reviewed_by !== null && !/seed|demo|truth|baseline/i.test(f.reviewed_by)
  ).length;

  // ---------- 工序卡 ----------
  const cardByStatus = countBy(cards, (c) => c.status);
  const lockedCards = ['locked', 'exported'].reduce((n, s) => n + (cardByStatus.get(s) ?? 0), 0);
  const revisionCards = cards.filter((c) => c.supersedes_card_id !== null).length;
  // 在签审流程里的卡：四关任一档都算“待签”，别只数最后两档（四级签审后前两档会一直是 0）
  const SIGNOFF_STATUSES = ['pending_doc', 'pending_review', 'pending_quality', 'pending_approve'];
  const pendingCards = SIGNOFF_STATUSES.reduce((n, s) => n + (cardByStatus.get(s) ?? 0), 0);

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
  );
  // ack 的“有效性”只说明有人填过理由，不代表理由经过人工核对图面。
  // 指令助手批量写入的理由是统一句式，单独计数，避免把“填了”当成“核过”。
  const ackReasons = withRule.flatMap((c) =>
    (c.rule_check?.items ?? [])
      .filter((i) => i.status === 'SKIP')
      .flatMap((i) =>
        (c.rule_check?.acks ?? [])
          .filter((a) => a.code === i.ruleCode && a.detail === i.detail)
          .map((a) => ({ code: a.code, actor: a.actor, reason: a.reason ?? '' }))
      )
  );
  const templateAcks = ackReasons.filter((a) => a.reason.includes('本图可见范围内无冲突')).length;
  const ackActors = countBy(ackReasons, (a) => a.actor ?? '未记录');

  // ---------- 草稿质量 ----------
  const stepTotal = steps.length;
  const needsConfirm = steps.filter((s) => s.needs_confirm).length;
  const withEquipment = steps.filter((s) => s.equipment && s.equipment.trim()).length;
  const basisCount = countBy(steps, (s) => s.basis_type);
  const stepConfirmed = steps.filter((s) => s.step_status !== 'draft').length;

  // 确认来源拆开：自动流水线 / 指令助手 / 登录账号 / 种子导入 / 无记录。
  // 不拆的话，“人工确认 100%”会把脚本写的确认也算成人工。
  const stepSource = (m: string | null): 'auto' | 'human' | 'seed' | 'none' => {
    if (!m) return 'none';
    if (m.startsWith('指令助手') || m === 'autopilot') return 'auto';
    if (/seed|demo|truth|baseline/i.test(m)) return 'seed';
    return 'human';
  };
  const stepSourceCount = countBy(
    steps.filter((s) => s.step_status !== 'draft'),
    (s) => stepSource(s.modified_by)
  );
  const stepHuman = stepSourceCount.get('human') ?? 0;
  const stepAuto = stepSourceCount.get('auto') ?? 0;
  const stepSeed = stepSourceCount.get('seed') ?? 0;
  const stepNoSource = stepSourceCount.get('none') ?? 0;

  // ---------- 签审 ----------
  const submits = signoffs.filter((s) => s.action === 'submit').length;
  const rejects = signoffs.filter((s) => s.action === 'reject').length;
  const docControlApproves = signoffs.filter((s) => s.role === 'doc_control' && s.action === 'approve').length;
  const reviewerApproves = signoffs.filter((s) => s.role === 'reviewer' && s.action === 'approve').length;
  const qualityApproves = signoffs.filter((s) => s.role === 'quality' && s.action === 'approve').length;
  const approverApproves = signoffs.filter((s) => s.role === 'approver' && s.action === 'approve').length;
  const authorSubmits = signoffs.filter((s) => s.role === 'author' && s.action === 'submit').length;

  const durationsSec: number[] = [];
  for (const c of cards) {
    if (!['locked', 'exported'].includes(c.status) || !c.locked_at) continue;
    const cardSubmits = signoffs
      .filter((s) => s.card_id === c.id && s.action === 'submit')
      .sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
    if (cardSubmits.length === 0) continue;
    const start = new Date(cardSubmits[0].created_at).getTime();
    const end = new Date(c.locked_at).getTime();
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      durationsSec.push((end - start) / 1000);
    }
  }
  const avgDurationSec = durationsSec.length
    ? durationsSec.reduce((a, b) => a + b, 0) / durationsSec.length
    : null;
  const medianDurationSec = medianOf(durationsSec);
  const minDurationSec = durationsSec.length ? Math.min(...durationsSec) : null;
  const maxDurationSec = durationsSec.length ? Math.max(...durationsSec) : null;
  // 全部样本都在 1 分钟内 = 连续点操作的节拍，不是人工审阅工时
  const durationIsClicks = durationsSec.length > 0 && (maxDurationSec ?? 0) < 120;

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
  // 失败调用的耗时不代表生成能力，只用成功样本算平均
  const genLogsOk = genLogs.filter((l) => l.status === 'success');
  const avgGenLatency = genLogsOk.length
    ? genLogsOk.reduce((n, l) => n + Number(l.latency_ms), 0) / genLogsOk.length / 1000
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
        <p className="font-semibold">本页能算什么、不能算什么</p>
        <ul className="mt-1 list-disc space-y-1 pl-4">
          <li>
            <b>不提供“识别准确率”</b>：库里没有与真值逐字段对齐的评测结果（<code>drawing_fields</code> 无真值列，
            当前 {fieldRows.length} 条字段里只有 {fieldWithConfidence} 条带识别置信度）。下方字段表给的是
            <b>采纳率</b> = 已确认且未被改值 / 已复核，含义是“人有没有改过它”，<b>不等于</b>抽对了；漏抽的字段根本不进分母。
          </li>
          <li>
            <b>字段的“已复核”多数不是人做的</b>：reviewed_by 分布为{' '}
            {[...fieldByReviewer.entries()].map(([k, v]) => `${k} ${v}`).join('、')}；
            其中判为登录账号复核的 {humanReviewedFields} 条。
          </li>
          <li>
            <b>“无法判定”覆盖只代表“填了理由”</b>：{skipItems.length} 项里已填 {ackedSkips.length} 项，
            其中 {templateAcks} 条是统一模板句式（含“本图可见范围内无冲突”），不能当逐项看图核对。
          </li>
          <li>
            <b>签审时长是操作节拍，不是工时</b>：样本取自 submit→locked 时间差，全部{' '}
            {durationsSec.length} 张卡里最长 {secText(maxDurationSec)}；若整批都在秒级，说明是连续点按，不能对外当“平均签审耗时”。
          </li>
          <li>
            离线批量评测（严格召回 / 精确率 / F1）不在本页：定义见 <code>docs/评测口径_v2_指标定义.md</code>，
            脚本为 <code>AI原生人才计划\法兰盘合成数据集-v1\metrics_v2.py</code>（读评测明细 csv 的 verdict 列）。
            本页只做运行态统计，两者口径不可混用。
          </li>
        </ul>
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
          label="签审时长中位（submit→locked）"
          value={medianDurationSec === null ? '—' : secText(medianDurationSec)}
          sub={
            durationsSec.length
              ? `样本 ${durationsSec.length} 张，区间 ${secText(minDurationSec)} – ${secText(maxDurationSec)}；均值 ${secText(avgDurationSec)}${
                  durationIsClicks ? '（最长不足 2 分钟，属连续操作节拍，非人工审阅工时）' : ''
                }`
              : '还没有完成锁定的卡，无法计算'
          }
        />
        <Stat
          label="平均核对耗时"
          value={timingMedian === null ? '—' : secText(timingMedian)}
          sub={
            timingColMissing
              ? '库中无 review_duration_sec 列（008 迁移未执行），此项不可算'
              : timingSecs.length
                ? `中位；均值 ${secText(timingAvg)}；样本 ${timingSecs.length} 张`
                : '列已建但没有任何“完成核对”记录，无法计算'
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
          label="“无法判定”填写覆盖"
          value={pct(ackedSkips.length, skipItems.length)}
          sub={
            skipItems.length
              ? `${ackedSkips.length} 项已填理由 / ${skipItems.length} 项无法判定；其中 ${templateAcks} 条为模板句式，见上方口径`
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
          sub={
            genLogsOk.length
              ? `分母 ${genLogsOk.length} 次成功的 generate 调用${
                  genLogs.length > genLogsOk.length ? `（另有 ${genLogs.length - genLogsOk.length} 次失败未计入）` : ''
                }`
              : '没有成功的 generate 耗时记录'
          }
        />
      </div>

      <Section
        title="图纸处理"
        desc={
          confRows.length === 0
            ? `共 ${drawings.length} 张；${drawings.length} 张都是直接导入字段，没有 OCR 置信度记录，低置信度分布不可算`
            : `共 ${drawings.length} 张；平均置信度低于 0.7 的 ${lowConfidence} 张（分母 ${confRows.length} 张有置信度）`
        }
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <StatusTable data={drawingByStatus} labels={DRAWING_STATUS} total={drawings.length} />
          <div className="overflow-hidden rounded-lg border border-line bg-white">
            <table className="tbl">
              <thead>
                <tr>
                  <th>字段采纳率（不等于识别准确率）</th>
                  <th className="w-20">已复核</th>
                  <th className="w-20">被改过</th>
                  <th className="w-24">采纳率</th>
                </tr>
              </thead>
              <tbody>
                {accuracy.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="text-slate-400">
                      还没有复核记录，无法计算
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
            <p className="border-t border-line px-3 py-2 text-[11px] leading-relaxed text-slate-500">
              口径：分子 = 复核为确认且没改过值（review_status=confirmed），分母 = 已复核（confirmed + corrected）。
              漏抽的字段不进分母，所以这不是召回率；为 100% 只说明“没人改过”，
              当前这批字段由 {[...fieldByReviewer.entries()].map(([k, v]) => `${k} ${v}`).join('、')} 写入，
              登录账号复核 {humanReviewedFields} 条。
            </p>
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
              <li>待文控：{cardByStatus.get('pending_doc') ?? 0} 张</li>
              <li>待工艺审核：{cardByStatus.get('pending_review') ?? 0} 张</li>
              <li>待质量审核：{cardByStatus.get('pending_quality') ?? 0} 张</li>
              <li>待批准：{cardByStatus.get('pending_approve') ?? 0} 张</li>
              <li>已驳回待修改：{cardByStatus.get('rejected') ?? 0} 张</li>
              <li>已锁定/已导出：{lockedCards} 张</li>
            </ul>
            <p className="mt-3 text-xs text-slate-500">
              签审记录：提交 {authorSubmits} 次、文控通过 {docControlApproves} 次、工艺通过{' '}
              {reviewerApproves} 次、质量通过 {qualityApproves} 次、主管批准 {approverApproves} 次、驳回{' '}
              {rejects} 次。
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
            <p className="font-medium">工序状态来源（不是“人工确认进度”）</p>
            <ul className="mt-2 space-y-1 text-slate-600">
              <li>
                非草稿状态合计：{stepConfirmed} / {stepTotal}（{pct(stepConfirmed, stepTotal)}）
              </li>
              <li>· 登录账号改的：{stepHuman}</li>
              <li>· 指令助手 / autopilot 自动改的：{stepAuto}</li>
              <li>· 种子/历史导入的：{stepSeed}</li>
              <li>· 没留 modified_by 的：{stepNoSource}</li>
            </ul>
            <div className="mt-2 h-2 rounded bg-slate-100">
              <div
                className="h-2 rounded bg-emerald-500"
                style={{ width: `${stepTotal ? (stepHuman / stepTotal) * 100 : 0}%` }}
              />
            </div>
            <p className="mt-2 text-[11px] text-slate-500">
              绿色只代表登录账号改动占比。按 `process_steps.modified_by` 判定：`指令助手*` / `autopilot` 记为自动，
              `seed*` / `demo*` / `truth*` 记为导入，其余记为登录账号。注意：用登录账号代为执行的操作无法与真人点击区分。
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
        数据来源：drawings / drawing_fields / process_cards / process_steps / card_signoffs / ai_logs / v_field_accuracy。
        统计为实时查询；单次读取受 PostgREST max-rows 限制（当前工序读 5000 行、字段 20000 行），超过上限时本页数字只代表已读取部分。
        页面不编造缺失值：没有样本的指标显示“—”，并注明为什么不可算。
      </p>
    </div>
  );
}
