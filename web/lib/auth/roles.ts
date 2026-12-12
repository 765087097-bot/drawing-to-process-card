/**
 * 角色与权限矩阵——全站唯一来源。
 *
 * 为什么要集中一张表：页面隐藏按钮只是"看起来对"，真正的边界必须在服务端
 * （middleware 按路径拦 + 关键接口按动作拦）。表写在一处，页面和接口都读它，
 * 才不会出现"页面藏了、接口还能调"的缝。
 *
 * 角色口径（D2 四级签审，一岗一关）：
 *   sales        销售员    —— 录客户图纸、跟进度；不签任何关
 *   doc_control  文控      —— 第 1 关：图纸号与版本有效性
 *   engineer     工艺员    —— 识别、核对、出卡、改工序、提交；兼第 2 关自校
 *   reviewer     工艺复核  —— 第 2 关：独立复核工序与参数
 *   quality      质量工程师 —— 第 3 关：关键特性、检验项与检验方式
 *   approver     主管      —— 第 4 关：终审批准并锁定、导出
 *   guest        访客      —— 飞书登录未分配角色的兜底，只能看首页列表
 *
 * 关卡与权限键的对应写在 lib/process/signoff.ts 的 STAGES 表里：每关声明自己
 * 需要哪个权限键，这里只负责"哪个岗位有哪个权限键"。改分工只改这张表。
 */

export type Role =
  | 'sales'
  | 'doc_control'
  | 'engineer'
  | 'reviewer'
  | 'quality'
  | 'approver'
  | 'guest';

export const ROLE_LABEL: Record<Role, string> = {
  sales: '销售员',
  doc_control: '文控',
  engineer: '工艺员',
  reviewer: '工艺复核',
  quality: '质量工程师',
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
  /** 第 1 关 文控：图纸号/版本有效性 */
  docControl: boolean;
  /** 第 2 关 工艺：工序与参数（通过/退回） */
  reviewCard: boolean;
  /** 第 3 关 质量：关键特性与检验（通过/退回） */
  qualityReview: boolean;
  /** 第 4 关 主管：终审批准并锁定 */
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
  docControl: false,
  reviewCard: false,
  qualityReview: false,
  approveLock: false,
  exportCard: false,
  viewMetrics: false,
  viewCardDetail: false,
};

export const PERMS: Record<Role, RolePerms> = {
  // 销售只录图纸：不再兼文控，文控是独立岗位（一岗一关，签字人才分得清）
  sales: { ...NONE, upload: true, parse: true },
  // 文控只看图号/版本是否对得上，不改工艺、不看工时参数
  doc_control: { ...NONE, docControl: true, viewCardDetail: true },
  engineer: {
    ...NONE,
    upload: true,
    parse: true,
    reviewFields: true,
    generate: true,
    editCard: true,
    submit: true,
    reviewCard: true,
    exportCard: true,
    viewMetrics: true,
    viewCardDetail: true,
  },
  reviewer: { ...NONE, reviewCard: true, viewMetrics: true, viewCardDetail: true },
  quality: { ...NONE, qualityReview: true, viewMetrics: true, viewCardDetail: true },
  approver: { ...NONE, approveLock: true, exportCard: true, viewMetrics: true, viewCardDetail: true },
  guest: { ...NONE },
};

export function isRole(v: string): v is Role {
  return (
    v === 'sales' ||
    v === 'doc_control' ||
    v === 'engineer' ||
    v === 'reviewer' ||
    v === 'quality' ||
    v === 'approver' ||
    v === 'guest'
  );
}

/** 账号 id 到角色的兜底映射（ACCOUNTS 里没写第 4 段时用） */
export function roleFromId(id: string): Role {
  const v = id.trim().toLowerCase();
  if (isRole(v)) return v;
  if (v.startsWith('sales')) return 'sales';
  if (v.startsWith('doc')) return 'doc_control';
  if (v.startsWith('eng')) return 'engineer';
  if (v.startsWith('rev')) return 'reviewer';
  if (v.startsWith('qua') || v.startsWith('qc')) return 'quality';
  if (v.startsWith('app')) return 'approver';
  return 'guest';
}

export function can(role: Role, perm: keyof RolePerms): boolean {
  return PERMS[role][perm];
}
