import { can, type Role } from '@/lib/auth/roles';
import { uploadEnabled } from '@/lib/env';
import type { WorkbenchNavGroup } from '@/components/workspace/WorkbenchNav';

/**
 * 工作台左栏的唯一事实来源：一条主线 + 治理工具。
 *
 * 主线按「一张图纸从进来到锁定的五步」组织，对应工序卡的 use case 生命周期；
 * 治理工具对应老师方法论的 L2 基座审计（日志）、L4 知识库（规则参数）、运营指标与两本账。
 * 角色能看到的条目只在这里判，和页面权限同源，避免「导航有、页面进不去」。
 */

/** 主线五步：每一步都落到一个真实可点的队列/列表，不在详情页里藏不可达的入口 */
const MAIN: { num: string; key: string; label: string; href: string; hint: string }[] = [
  { num: '01', key: 'drawings', label: '收图与图纸', href: '/', hint: '图纸清单、状态与搜索，上传也从这里进' },
  { num: '02', key: 'todo', label: '待识别', href: '/?dstatus=todo', hint: '上传后还没解析出字段，点进去跑识别' },
  { num: '03', key: 'confirm', label: '待核对', href: '/confirm', hint: 'AI 拿不准、需要人拍板的部分' },
  { num: '04', key: 'review', label: '待出卡', href: '/?dstatus=review', hint: '字段已核对，生成工序卡草稿' },
  { num: '05', key: 'sign', label: '待签审', href: '/?dstatus=done', hint: '已出卡，走审核→批准→锁定' },
];

export function workbenchNav(role: Role, pending: number): WorkbenchNavGroup[] {
  const main = MAIN.filter((m) => {
    if (m.key === 'confirm') return can(role, 'reviewFields') || can(role, 'editCard');
    if (m.key === 'upload') return can(role, 'upload') && uploadEnabled();
    return true;
  }).map((m) => ({
    num: m.num,
    href: m.href,
    label: m.label,
    hint: m.hint,
    badge: m.key === 'confirm' ? pending : undefined,
  }));

  const tools = [
    ...(can(role, 'viewMetrics')
      ? [
          { href: '/metrics', label: '指标看板', hint: '准确率、修改率、耗时与成本' },
          { href: '/corrections', label: '修正台账', hint: '人工改过什么、越用是否越准' },
        ]
      : []),
    { href: '/desk', label: '规则与参数', hint: '规则、参数、错例经验与运行日志' },
    ...(can(role, 'viewCardDetail')
      ? [{ href: '/chat', label: '问答', hint: '只读问答：积压、字段、工时、规则' }]
      : []),
  ];

  return [
    { id: 'main', title: '工序卡主线', items: main },
    ...(tools.length ? [{ id: 'tools', title: '治理与审计', items: tools }] : []),
  ];
}
