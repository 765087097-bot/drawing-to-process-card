/**
 * 角色与权限矩阵——全站唯一来源。
 *
 * 为什么要集中一张表：页面隐藏按钮只是"看起来对"，真正的边界必须在服务端
 * （middleware 按路径拦 + 关键接口按动作拦）。表写在一处，页面和接口都读它，
 * 才不会出现"页面藏了、接口还能调"的缝。
 *
 * 角色口径（制造业常规，可按实际调整）：
 *   sales    销售员  —— 录客户图纸、跟进度；不碰工艺内容
 *   engineer 工艺员  —— 识别、核对、出卡、改工序、提交审核
 *   reviewer 审核员  —— 只看成品卡、做审核（通过/退回）；不能改工序
 *   approver 主管    —— 终审批准与锁定、导出；不做日常编辑
 *   guest    访客    —— 飞书登录未分配角色的兜底，只能看首页列表
 */

export type Role = 'sales' | 'engineer' | 'reviewer' | 'approver' | 'guest';

export const ROLE_LABEL: Record<Role, string> = {
  sales: '销售员',
  engineer: '工艺员',
  reviewer: '审核员',
  approver: '主管',
  guest: '访客',
};

export interface RolePerms {
  /** 上传客户图纸 */
  upload: boolean;
  /** 触发 OCR 与字段抽取 */
  parse: boolean;
  /** 进核对页并逐项确认字段 */
  reviewFields: boolean;
  /** 由字段生成工序卡草稿 */
  generate: boolean;
  /** 改工序、改参数（revise / steps） */
  editCard: boolean;
  /** 提交给审核 */
  submit: boolean;
  /** 审核通过/退回 */
  reviewCard: boolean;
  /** 终审批准并锁定 */
  approveLock: boolean;
  /** 导出 xlsx/pdf */
  exportCard: boolean;
  /** 指标看板与修正台账 */
  viewMetrics: boolean;
  /** 查看工序卡详情（含工时、参数） */
  viewCardDetail: boolean;
}

const NONE: RolePerms = {
  upload: false,
  parse: false,
  reviewFields: false,
  generate: false,
  editCard: false,
  submit: false,
  reviewCard: false,
  approveLock: false,
  exportCard: false,
  viewMetrics: false,
  viewCardDetail: false,
};

export const PERMS: Record<Role, RolePerms> = {
  sales: { ...NONE, upload: true, parse: true },
  engineer: {
    ...NONE,
    upload: true,
    parse: true,
    reviewFields: true,
    generate: true,
    editCard: true,
    submit: true,
    exportCard: true,
    viewMetrics: true,
    viewCardDetail: true,
  },
  reviewer: { ...NONE, reviewCard: true, viewMetrics: true, viewCardDetail: true },
  approver: { ...NONE, approveLock: true, exportCard: true, viewMetrics: true, viewCardDetail: true },
  guest: { ...NONE },
};

export function isRole(v: string): v is Role {
  return v === 'sales' || v === 'engineer' || v === 'reviewer' || v === 'approver' || v === 'guest';
}

/** 账号 id 到角色的兜底映射（ACCOUNTS 里没写第 4 段时用） */
export function roleFromId(id: string): Role {
  const v = id.trim().toLowerCase();
  if (isRole(v)) return v;
  if (v.startsWith('sales')) return 'sales';
  if (v.startsWith('eng')) return 'engineer';
  if (v.startsWith('rev')) return 'reviewer';
  if (v.startsWith('app')) return 'approver';
  return 'guest';
}

export function can(role: Role, perm: keyof RolePerms): boolean {
  return PERMS[role][perm];
}
