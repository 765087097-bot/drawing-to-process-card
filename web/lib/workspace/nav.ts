import { can, type Role } from '@/lib/auth/roles';
import { uploadEnabled } from '@/lib/env';

/**
 * 工作台左栏目录的唯一事实来源。
 *
 * 形态（桌面宽屏）：
 *   左栏 = 目录，点击只切换中间/右侧，不整页跳转；
 *   中间 = 上传图纸 + 进展 + 图纸清单（一直可见）；
 *   右侧 = 待确认 / 总控台 / 指标看板 / 修正台账（按点击切换）+ 右下角 AI 问答。
 *
 * 每个条目带 target，说明它作用在哪个区域：
 *   center —— 中间画布（滚动定位）
 *   panel  —— 右侧内容面板（切换显示）
 *   chat   —— 右下角 AI 问答（聚焦输入框）
 */

export type PanelId = 'confirm' | 'desk' | 'metrics' | 'corrections';

export type RailItem = {
  id: string;
  num: string;
  label: string;
  hint: string;
  target: 'center' | 'panel' | 'chat';
  panel?: PanelId;
  badge?: number;
};

export type RailGroup = {
  id: string;
  title: string;
  items: RailItem[];
};

export function workbenchRail(role: Role, pending: number): RailGroup[] {
  const main: RailItem[] = [{ id: 'upload', num: '01', label: '上传图纸', hint: '客户图纸入库：上传、去重、排队识别', target: 'center' }];

  if (can(role, 'reviewFields') || can(role, 'editCard')) {
    main.push({ id: 'confirm', num: '02', label: '待确认', hint: 'AI 拿不准、规则要求人拍板的部分', target: 'panel', panel: 'confirm', badge: pending });
  }

  main.push(
    { id: 'drawings', num: '03', label: '图纸清单', hint: '全部法兰盘的状态、搜索与下一步', target: 'center' },
    { id: 'desk', num: '04', label: '总控台', hint: '规则、参数、错例经验与运行日志', target: 'panel', panel: 'desk' }
  );

  const tools: RailItem[] = [];
  if (can(role, 'viewMetrics')) {
    tools.push(
      { id: 'metrics', num: '05', label: '指标看板', hint: '准确率、修改率、耗时与成本', target: 'panel', panel: 'metrics' },
      { id: 'corrections', num: '06', label: '修正台账', hint: '人工改过什么、越用是否越准', target: 'panel', panel: 'corrections' }
    );
  }
  if (can(role, 'viewCardDetail')) {
    tools.push({ id: 'chat', num: '07', label: 'AI 问答', hint: '只读问答：积压、字段、工时、规则', target: 'chat' });
  }

  return [
    { id: 'main', title: '收图到出卡', items: main },
    ...(tools.length ? [{ id: 'tools', title: '治理与审计', items: tools }] : []),
  ];
}

/** 一个角色能看哪些右侧面板（与导航同源，避免「导航有、面板空白」） */
export function visiblePanels(role: Role): PanelId[] {
  const out: PanelId[] = [];
  if (can(role, 'reviewFields') || can(role, 'editCard')) out.push('confirm');
  out.push('desk');
  if (can(role, 'viewMetrics')) out.push('metrics', 'corrections');
  return out;
}
