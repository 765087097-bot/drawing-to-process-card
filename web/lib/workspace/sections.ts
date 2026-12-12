import { can, type Role } from '@/lib/auth/roles';
import { uploadEnabled } from '@/lib/env';

/** 左栏/顶栏共用的一处分区描述 */
export type NavItem = { id: string; label: string; hint?: string };

/**
 * 单页工作的分区清单（唯一事实来源）。
 *
 * 顶栏第二行导航和首页的分区渲染都读这里：谁能看到哪一块只在这个文件里判，
 * 避免出现「导航里有、页面上没有」或反过来——那会让人点进一个空分区。
 *
 * 顺序就是阅读顺序：先看（图纸）→ 再做（待确认、上传）→ 再对（指标、台账）→ 再查（总控台、问答）。
 */
export function workspaceSections(role: Role): NavItem[] {
  return [
    { id: 'drawings', label: '图纸', hint: '图纸清单、状态与搜索' },
    ...(can(role, 'reviewFields') || can(role, 'editCard')
      ? [{ id: 'confirm', label: '待确认', hint: 'AI 拿不准、需要人拍板的部分' }]
      : []),
    ...(can(role, 'upload') && uploadEnabled() ? [{ id: 'upload', label: '上传', hint: '客户图纸入库与识别' }] : []),
    ...(can(role, 'viewMetrics')
      ? [
          { id: 'metrics', label: '指标', hint: '准确率、修改率、耗时与成本' },
          { id: 'ledger', label: '台账', hint: '人工改过什么、越用是否越准' },
        ]
      : []),
    { id: 'desk', label: '总控台', hint: '规则、参数与运行日志' },
    ...(can(role, 'viewCardDetail')
      ? [{ id: 'chat', label: '问答', hint: '只读问答：积压、字段、工时、规则' }]
      : []),
  ];
}

/** 某个分区是否对该角色可见（渲染分区时用，和导航同源） */
export function hasSection(sections: NavItem[], id: string): boolean {
  return sections.some((s) => s.id === id);
}
