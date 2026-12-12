import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fieldSetHash, type FingerprintField } from './field-set';
import { pendingSkipItems, runRuleCheck } from './validate';
import { embedCardById } from './card-embed';

/**
 * 第 7 步：四级签审 + 版本锁定/改版（D2 口径）。
 *
 * 状态机（只允许下列迁移，其余一律拒绝）：
 *   draft / generated / editing / rejected --工艺员提交--> pending_doc
 *   pending_doc     --文控通过（图纸/版本有效性）--> pending_review
 *   pending_review  --工艺通过（工序与参数）--> pending_quality
 *   pending_quality --质量通过（关键特性与检验）--> pending_approve
 *   pending_approve --主管批准--> locked
 *   任一关驳回 --> rejected（下一轮由工艺员重新提交，新开一个签审轮次）
 *   locked / exported --改版--> 新建 card_version+1 的 draft，旧版保持 locked
 *
 * 四条硬约束：
 *   1. 提交前必须重跑规则校验，存在 BLOCK 不允许提交（不信任页面上的旧结果）。
 *   2. 每一道工序都必须被工艺员确认或修改过，草稿状态不允许提交。
 *   3. 四关必须逐级通过，不能跳关；每关只能处理自己那一档状态。
 *   4. 同一张卡、同一轮次内，同一个人不能签两关（与库里的
 *      assert_distinct_signoffs() 触发器口径一致：靠 role 区分，
 *      所以"工艺员提交 + 工艺关自校"是允许的，跨两个 approve 关才拦）。
 *      演示期没有 SSO，签名人以登录身份为准（接口不接受前端传 actor）。
 */

export type SignoffRole = 'author' | 'doc_control' | 'reviewer' | 'quality' | 'approver';
export type SignoffAction = 'submit' | 'approve' | 'reject' | 'revoke';

/** 四关定义：唯一事实来源，页面、接口、导出都从这里取文案与顺序 */
export interface StageSpec {
  no: number;
  /** 写入 card_signoffs.role 的值 */
  role: Exclude<SignoffRole, 'author'>;
  /** 该关要处理的状态 */
  status: string;
  /** 通过后进入的状态 */
  passTo: string;
  /** 关卡名（与库函数 signoff_stage() 的 stage_name 对齐） */
  label: string;
  /** 需要的角色权限键（见 lib/auth/roles.ts） */
  perm: 'docControl' | 'reviewCard' | 'qualityReview' | 'approveLock';
}

export const STAGES: StageSpec[] = [
  { no: 1, role: 'doc_control', status: 'pending_doc', passTo: 'pending_review', label: '文控·图纸版本有效性', perm: 'docControl' },
  { no: 2, role: 'reviewer', status: 'pending_review', passTo: 'pending_quality', label: '工艺·工序与参数', perm: 'reviewCard' },
  { no: 3, role: 'quality', status: 'pending_quality', passTo: 'pending_approve', label: '质量·关键特性与检验', perm: 'qualityReview' },
  { no: 4, role: 'approver', status: 'pending_approve', passTo: 'locked', label: '主管·发布签审', perm: 'approveLock' },
];

/**
 * 历史三级卡（signoff_scheme = 'three_level'）：010 之前就提交/锁定/在途的卡，
 * 它们只签过 author → reviewer → approver，按四级重算等于篡改历史证据。
 * 所以工艺关通过后直接进主管关，中间不留 pending_doc / pending_quality。
 * 关卡号与库函数 signoff_stage(p_status, p_scheme) 保持一致（2 / 4）。
 */
export const THREE_LEVEL_STAGES: StageSpec[] = [
  { no: 2, role: 'reviewer', status: 'pending_review', passTo: 'pending_approve', label: '工艺·技术可行性（三级历史卡）', perm: 'reviewCard' },
  { no: 4, role: 'approver', status: 'pending_approve', passTo: 'locked', label: '主管·发布签审', perm: 'approveLock' },
];

/** 按签审方案取关卡表：库里标 three_level 的走三级，其余一律四级 */
export function stagesFor(scheme: string | null | undefined): StageSpec[] {
  return scheme === 'three_level' ? THREE_LEVEL_STAGES : STAGES;
}

/** 按状态找当前待办关；不在签审流程中返回 null */
export function stageOfStatus(status: string): StageSpec | null {
  return STAGES.find((s) => s.status === status) ?? null;
}

export interface SignoffRow {
  id: string;
  card_id: string;
  role: SignoffRole;
  actor: string;
  action: SignoffAction;
  comment: string | null;
  created_at: string;
}

export class SignoffError extends Error {
  status: number;
  hint?: string;
  constructor(status: number, message: string, hint?: string) {
    super(message);
    this.status = status;
    this.hint = hint;
  }
}

interface CardRow {
  id: string;
  drawing_id: string;
  card_no: string;
  card_version: number;
  status: string;
  signoff_scheme?: string | null;
  blocked_count: number;
  rule_check: unknown;
  similar_cases: unknown;
}

interface StepLite {
  id: string;
  step_no: string;
  step_name: string;
  step_status: string;
  unit_time_min: number | null;
}

const EDITABLE = ['draft', 'generated', 'editing', 'rejected'];
const SUBMITTABLE = EDITABLE;

async function loadCard(db: SupabaseClient, cardId: string): Promise<CardRow> {
  const { data, error } = await db
    .from('process_cards')
    .select('id, drawing_id, card_no, card_version, status, signoff_scheme, blocked_count, rule_check, similar_cases')
    .eq('id', cardId)
    .maybeSingle<CardRow>();
  if (error) throw new SignoffError(500, `读取工序卡失败：${error.message}`);
  if (!data) throw new SignoffError(404, '工序卡不存在');
  return data;
}

async function loadHistory(db: SupabaseClient, cardId: string): Promise<SignoffRow[]> {
  const { data, error } = await db
    .from('card_signoffs')
    .select('id, card_id, role, actor, action, comment, created_at')
    .eq('card_id', cardId)
    .order('created_at', { ascending: false });
  if (error) throw new SignoffError(500, `读取签审记录失败：${error.message}`);
  return (data ?? []) as SignoffRow[];
}

/** 本轮签审起点：最近一次 submit。驳回后重新提交会让上一轮的同意失效。 */
function cycleStart(history: SignoffRow[]): string {
  return history.find((s) => s.action === 'submit')?.created_at ?? '';
}

function findInCycle(
  history: SignoffRow[],
  role: SignoffRole,
  action: SignoffAction
): SignoffRow | undefined {
  const start = cycleStart(history);
  return history.find((s) => s.role === role && s.action === action && s.created_at >= start);
}

async function insertSignoff(
  db: SupabaseClient,
  cardId: string,
  role: SignoffRole,
  action: SignoffAction,
  actor: string,
  comment: string | null
): Promise<string> {
  const { data, error } = await db
    .from('card_signoffs')
    .insert({ card_id: cardId, role, action, actor, comment })
    .select('id')
    .single();
  if (error) throw new SignoffError(500, `写入签审记录失败：${error.message}`);
  return data.id as string;
}

async function dropSignoff(db: SupabaseClient, id: string): Promise<void> {
  await db.from('card_signoffs').delete().eq('id', id);
}

async function guardedUpdate(
  db: SupabaseClient,
  cardId: string,
  expectedStatus: string,
  patch: Record<string, unknown>
): Promise<void> {
  const { data, error } = await db
    .from('process_cards')
    .update(patch)
    .eq('id', cardId)
    .eq('status', expectedStatus)
    .select('id');
  if (error) throw new SignoffError(500, `更新卡片状态失败：${error.message}`);
  if (!data || data.length === 0) {
    throw new SignoffError(409, '卡片状态已变化，请刷新页面后重试');
  }
}

/** 工艺员提交：先确认工序已逐条确认、规则无阻断，再进入待文控（四级签审第 1 关） */
export async function submitCard(
  db: SupabaseClient,
  cardId: string,
  actor: string,
  comment?: string
) {
  const card = await loadCard(db, cardId);
  if (!SUBMITTABLE.includes(card.status)) {
    throw new SignoffError(409, `当前状态「${card.status}」不能提交审核`);
  }

  // 卡必须对应当前字段：字段改过再提交，等于拿旧工艺去签审。
  const storedHash = (card.rule_check as { field_set_hash?: string } | null)?.field_set_hash ?? null;
  const { data: fRows, error: fErr } = await db
    .from('drawing_fields')
    .select('field_key, field_value, corrected_value, value_num, tol_upper, tol_lower, unit, review_status')
    .eq('drawing_id', card.drawing_id);
  if (fErr) throw new SignoffError(500, `读取字段失败：${fErr.message}`);
  if (!storedHash || storedHash !== fieldSetHash((fRows ?? []) as FingerprintField[])) {
    throw new SignoffError(
      409,
      '字段已变更（或此卡未记录字段版本），本卡不能提交',
      '请回核对页确认字段后重新生成工序卡；旧卡仅作历史记录。'
    );
  }

  const { data: stepRows, error: sErr } = await db
    .from('process_steps')
    .select('id, step_no, step_name, step_status, unit_time_min')
    .eq('card_id', cardId)
    .order('seq');
  if (sErr) throw new SignoffError(500, `读取工序失败：${sErr.message}`);
  const steps = (stepRows ?? []) as StepLite[];
  if (steps.length === 0) throw new SignoffError(409, '工序卡没有工序，不能提交');

  // 工时定额是排产与成本核算的依据，缺了这张卡到车间也排不了。
  // AI 不编工时（没有工时数据库支撑），所以这一项必须由工艺员在提交前补齐。
  const noTime = steps.filter((s) => s.unit_time_min === null || s.unit_time_min === undefined);
  if (noTime.length > 0) {
    throw new SignoffError(
      409,
      `还有 ${noTime.length}/${steps.length} 道工序缺单件工时定额：` +
        noTime.map((s) => `${s.step_no} ${s.step_name}`).join('、'),
      '在工序表填入单件工时（分钟）后再提交；工时是排产依据，系统不代填'
    );
  }

  const unconfirmed = steps.filter((s) => s.step_status === 'draft');
  if (unconfirmed.length > 0) {
    throw new SignoffError(
      409,
      `还有 ${unconfirmed.length}/${steps.length} 道工序未确认：` +
        unconfirmed.map((s) => `${s.step_no} ${s.step_name}`).join('、'),
      '在工序表逐条点“确认”或编辑后保存；未经确认的工序不能进入签审'
    );
  }

  // 提交前重跑规则：页面上的旧结果可能已经过期，不能作为放行依据
  let report;
  try {
    report = await runRuleCheck(db, cardId);
  } catch (e) {
    throw new SignoffError(500, `规则校验失败：${(e as Error).message}`);
  }
  if (report.blocked > 0) {
    throw new SignoffError(
      409,
      `规则校验有 ${report.blocked} 项阻断，不能提交审核`,
      '打开规则明细按提示补齐（缺检验项、材料未确认等）后重新校验'
    );
  }

  // “无法判定”不是通过。系统没数据源判断的项，必须由具体的人确认并写明理由，
  // 否则一张卡可以带着若干条从未被验证的规则直接进入签审。
  const pendingSkips = pendingSkipItems(report);
  if (pendingSkips.length > 0) {
    throw new SignoffError(
      409,
      `还有 ${pendingSkips.length} 项“无法判定”未人工确认：` +
        pendingSkips.map((i) => `${i.ruleCode} ${i.name}`).join('、'),
      '在规则面板勾选这些项并写明确认理由后重新提交；“无法判定”不等于没有问题'
    );
  }

  const signoffId = await insertSignoff(db, cardId, 'author', 'submit', actor, comment?.trim() || null);
  try {
    await guardedUpdate(db, cardId, card.status, { status: 'pending_doc' });
  } catch (e) {
    await dropSignoff(db, signoffId);
    throw e;
  }
  return { status: 'pending_doc', rules: report };
}

/**
 * 逐关签审：一个函数覆盖文控 / 工艺 / 质量 / 主管四关。
 *
 * 为什么不再写三个 almost-same 的函数：四关的差异只有"读哪档状态、写哪档状态、
 * 写哪个 role"，其余（本轮提交存在、不重复签、不跨关同人、驳回要理由、
 * 主管关要锁定哈希）完全一样。写成表驱动的推进，新增关卡只改 STAGES。
 */
export async function signStage(
  db: SupabaseClient,
  cardId: string,
  role: StageSpec['role'],
  actor: string,
  decision: 'approve' | 'reject',
  comment?: string
) {
  const card = await loadCard(db, cardId);
  // 按卡的签审方案取关卡表：三级历史卡没有文控/质量两关，通过后直接进主管关
  const stages = stagesFor(card.signoff_scheme);
  const stage = stages.find((s) => s.role === role);
  if (!stage) {
    throw new SignoffError(
      409,
      `这张卡按${card.signoff_scheme === 'three_level' ? '三级' : '四级'}签审，没有「${role}」这一关`,
      card.signoff_scheme === 'three_level'
        ? '历史三级卡只有工艺复核与主管两关在途；四级流程从新提交的卡开始'
        : undefined
    );
  }
  if (card.status !== stage.status) {
    throw new SignoffError(
      409,
      `当前状态「${card.status}」不在第 ${stage.no} 关（${stage.label}）`,
      `第 ${stage.no} 关只能处理「${stage.status}」的卡`
    );
  }
  if (decision === 'reject' && (comment ?? '').trim().length < 2) {
    throw new SignoffError(400, '驳回必须写明理由（至少 2 个字）');
  }

  const history = await loadHistory(db, cardId);
  const submit = findInCycle(history, 'author', 'submit');
  if (!submit) throw new SignoffError(409, '没有找到本轮提交记录，请让工艺员重新提交');

  // 本轮已通过的关：用于拦重复签、拦同一人跨关签
  const priorApproves = history.filter((s) => s.action === 'approve' && s.created_at >= cycleStart(history));

  if (decision === 'approve') {
    const dup = priorApproves.find((s) => s.role === stage.role);
    if (dup) {
      throw new SignoffError(409, `本轮第 ${stage.no} 关已由 ${dup.actor} 通过，不能重复签`);
    }
    const same = priorApproves.find((s) => s.actor === actor);
    if (same) {
      throw new SignoffError(
        403,
        `同一张卡不能由同一人连签两关（${actor} 已在「${same.role}」关签过）`,
        '四级签审要求每关由不同岗位签字；演示期请换对应岗位账号'
      );
    }
    // 文控/质量两关必须是提交人以外的人：自己写的工艺自己验版本、自己验检验项，
    // 等于没验。工艺关允许提交人自校（D2 决策），主管关已被上面的规则挡住同人连签。
    if (['doc_control', 'quality'].includes(stage.role) && submit.actor === actor) {
      throw new SignoffError(
        403,
        `第 ${stage.no} 关（${stage.label}）不能由提交人 ${actor} 自己签`,
        '换文控/质量岗位账号来签这一关'
      );
    }
  }

  // 主管关通过 = 锁定，锁定哈希此时生成（内容定稿的快照）
  const lockInfo = stage.role === 'approver' && decision === 'approve'
    ? await buildLockInfo(db, cardId, actor)
    : null;

  const signoffId = await insertSignoff(
    db,
    cardId,
    stage.role,
    decision === 'approve' ? 'approve' : 'reject',
    actor,
    comment?.trim() || null
  );

  try {
    if (stage.role === 'approver' && decision === 'approve') {
      const now = new Date().toISOString();
      await guardedUpdate(db, cardId, stage.status, {
        status: 'locked',
        locked_at: now,
        confirmed_by: actor,
        confirmed_at: now,
        lock_hash: lockInfo?.hash,
      });
    } else {
      await guardedUpdate(db, cardId, stage.status, {
        status: decision === 'approve' ? stage.passTo : 'rejected',
      });
    }
  } catch (e) {
    await dropSignoff(db, signoffId);
    throw e;
  }

  // 批准即入池：定稿卡的摘要写进向量库，下次相似检索才召得到它。
  // 失败只记日志，不回滚签审——向量是"找参考"的增强，不是合规前置条件。
  if (stage.role === 'approver' && decision === 'approve') {
    const r = await embedCardById(db, cardId);
    if (r.status === 'failed') console.warn(`[card-embed] ${card.card_no} 入池失败：${r.reason}`);
  }

  return {
    stage: { no: stage.no, role: stage.role, label: stage.label },
    status: decision === 'approve' ? stage.passTo : 'rejected',
    lockHash: lockInfo?.hash ?? null,
  };
}

/** 锁定哈希：对卡片身份 + 全部工序的可执行字段做 SHA-256，导出/审计时校验是否被改过 */
export function computeLockHash(card: CardRow, steps: Record<string, unknown>[]): string {
  const payload = {
    card_no: card.card_no,
    card_version: card.card_version,
    drawing_id: card.drawing_id,
    steps: steps.map((s) => ({
      seq: s.seq,
      step_no: s.step_no,
      step_name: s.step_name,
      step_content: s.step_content,
      equipment: s.equipment,
      fixture: s.fixture,
      tool: s.tool,
      gauge: s.gauge,
      spindle_rpm: s.spindle_rpm,
      feed_rate: s.feed_rate,
      cut_depth: s.cut_depth,
      cooling: s.cooling,
      effective_date: s.effective_date,
      unit_time_min: s.unit_time_min,
      setup_time_min: s.setup_time_min,
      inspection_item: s.inspection_item,
      inspection_method: s.inspection_method,
      first_article: s.first_article,
      patrol_freq: s.patrol_freq,
      operator: s.operator,
    })),
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

async function buildLockInfo(db: SupabaseClient, cardId: string, _actor: string) {
  const card = await loadCard(db, cardId);
  const { data, error } = await db
    .from('process_steps')
    .select(
      'seq, step_no, step_name, step_content, equipment, fixture, tool, gauge, spindle_rpm, feed_rate, cut_depth, cooling, effective_date, unit_time_min, setup_time_min, inspection_item, inspection_method, first_article, patrol_freq, operator'
    )
    .eq('card_id', cardId)
    .order('seq');
  if (error) throw new SignoffError(500, `读取工序失败：${error.message}`);
  return { hash: computeLockHash(card, (data ?? []) as Record<string, unknown>[]) };
}

const STEP_COPY_FIELDS = [
  'seq',
  'step_no',
  'step_name',
  'step_content',
  'equipment',
  'fixture',
  'tool',
  'gauge',
  'spindle_rpm',
  'feed_rate',
  'cut_depth',
  'cooling',
  'unit_time_min',
  'setup_time_min',
  'inspection_item',
  'inspection_method',
  'first_article',
  'patrol_freq',
  'operator',
  'basis_type',
  'basis',
  'basis_ref',
] as const;

/** 改版：锁定卡不可改，新建 card_version+1，记录被替代版本与改版原因 */
export async function reviseCard(
  db: SupabaseClient,
  cardId: string,
  actor: string,
  reason: string
) {
  const card = await loadCard(db, cardId);
  if (!['locked', 'exported'].includes(card.status)) {
    throw new SignoffError(409, `当前状态「${card.status}」不能改版，只有已锁定/已导出的卡才需要改版`);
  }
  if (reason.trim().length < 5) {
    throw new SignoffError(400, '改版原因必须写清楚（至少 5 个字），审计要能回答“为什么改”');
  }

  const { data: latest, error: lErr } = await db
    .from('process_cards')
    .select('id, card_version, status')
    .eq('card_no', card.card_no)
    .order('card_version', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (lErr) throw new SignoffError(500, `查询版本失败：${lErr.message}`);
  if (latest && latest.id !== card.id && !['locked', 'exported'].includes(latest.status as string)) {
    throw new SignoffError(
      409,
      `已存在未完成的新版本 v${latest.card_version}，请先把那一版签审完成或删除`
    );
  }
  const nextVersion = Number(latest?.card_version ?? card.card_version) + 1;

  const { data: created, error: iErr } = await db
    .from('process_cards')
    .insert({
      drawing_id: card.drawing_id,
      card_no: card.card_no,
      card_version: nextVersion,
      status: 'draft',
      generated_by_ai: false,
      model_used: '人工改版',
      similar_cases: card.similar_cases,
      created_by: actor,
      supersedes_card_id: card.id,
      change_reason: reason.trim(),
    })
    .select('id, card_no, card_version')
    .single();
  if (iErr) throw new SignoffError(500, `新建版本失败：${iErr.message}`);

  const { data: steps, error: sErr } = await db
    .from('process_steps')
    .select(STEP_COPY_FIELDS.join(', '))
    .eq('card_id', card.id)
    .order('seq');
  if (sErr) {
    await db.from('process_cards').delete().eq('id', created.id);
    throw new SignoffError(500, `读取旧版工序失败：${sErr.message}`);
  }

  if ((steps ?? []).length > 0) {
    const rows = (steps as unknown as Record<string, unknown>[]).map((s) => {
      const row: Record<string, unknown> = { card_id: created.id };
      for (const f of STEP_COPY_FIELDS) row[f] = s[f];
      row.step_status = 'draft';
      return row;
    });
    const { error: cErr } = await db.from('process_steps').insert(rows);
    if (cErr) {
      await db.from('process_cards').delete().eq('id', created.id);
      throw new SignoffError(500, `复制工序失败：${cErr.message}`);
    }
  }

  return {
    cardId: created.id as string,
    cardNo: created.card_no as string,
    cardVersion: Number(created.card_version),
    supersedes: { cardId: card.id, cardVersion: card.card_version },
  };
}

export { EDITABLE };
