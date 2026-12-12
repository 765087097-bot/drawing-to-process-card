import { can, type Role } from '@/lib/auth/roles';
import { uploadEnabled } from '@/lib/env';

/**
 * 单页工作台的左栏目录（唯一事实来源）。
 *
 * 形态：一张台面 —— 左栏只做「目录 + 定位」，右侧是一条连续画布，
 * 七个模块按业务发生顺序（收图 → 待人拍板 → 清单 → 规则 → 指标 → 台账 → 问答）排下来，
 * 点击左栏只是滚动定位（锚点），不换页面、不重新渲染、不会出现「点了没反应」。
 *
 * 权限沿用 ROUTE_RULES 的角色能力：看不到的条目既不进目录，也不在画布上渲染，
 * 避免出现「导航有、点进去 403」。
 */

export type RailItem = {
  /** 画布上的锚点 id，也是左栏 href 的片段 */
  id: string;
  num: string;
  label: string;
  hint: string;
  badge?: number;
};

export type RailGroup = {
  id: string;
  title: string;
  items: RailItem[];
};

export function workbenchRail(role: Role, pending: number): RailGroup[] {
  const main: RailItem[] = [
    { id: 'upload', num: '01', label: '上传图纸', hint: '客户图纸入库：上传、去重、排队识别' },
  ];
  if (can(role, 'reviewFields') || can(role, 'editCard')) {
    main.push({ id: 'confirm', num: '02', label: '待确认', hint: 'AI 拿不准、规则要求人拍板的部分', badge: pending });
  }
  main.push(
    { id: 'drawings', num: '03', label: '图纸清单', hint: '65 张法兰盘的状态、搜索与下一步' },
    { id: 'desk', num: '04', label: '总控台', hint: '规则、参数、错例经验与运行日志' }
  );

  const tools: RailItem[] = [];
  if (can(role, 'viewMetrics')) {
    tools.push(
      { id: 'metrics', num: '05', label: '指标看板', hint: '准确率、修改率、耗时与成本' },
      { id: 'corrections', num: '06', label: '修正台账', hint: '人工改过什么、越用是否越准' }
    );
  }
  if (can(role, 'viewCardDetail')) {
    tools.push({ id: 'chat', num: '07', label: '问答', hint: '只读问答：积压、字段、工时、规则' });
  }

  return [
    { id: 'main', title: '收图到出卡', items: main },
    ...(tools.length ? [{ id: 'tools', title: '治理与审计', items: tools }] : []),
  ];
}

/** 画布上的模块顺序与左栏同源：谁在前面谁先渲染，避免两处顺序不一致 */
export const CANVAS_ORDER = ['upload', 'confirm', 'drawings', 'desk', 'metrics', 'corrections', 'chat'] as const;

/** 角色能不能看这个模块（画布渲染前用它过滤） */
export function canSeeModule(id: string, role: Role): boolean {
  switch (id) {
    case 'upload':
      return uploadEnabled() && can(role, 'upload');
    case 'confirm':
      return can(role, 'reviewFields') || can(role, 'editCard');
    case 'metrics':
    case 'corrections':
      return can(role, 'viewMetrics');
    case 'chat':
      return can(role, 'viewCardDetail');
    default:
      return true;
  }
}
