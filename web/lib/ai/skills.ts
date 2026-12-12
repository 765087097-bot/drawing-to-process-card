import type { ToolName } from '@/lib/ai/chat-tools';

/**
 * 技能（Skill）：给同一个问答引擎换"工作姿势"
 *
 * 设计取舍：
 *   · 技能不改代码、不改数据库，只做两件事——**限定可用工具** + **追加一段作业要求**。
 *     这样任何技能都不会绕过只读边界，也不可能凭空多出写权限。
 *   · 工具越少，模型越不容易乱查；"签审积压"这个技能只给它 pending_queue，
 *     它就不可能去翻字段、编尺寸。
 *   · 每个技能写清"什么问题该问它"，否则用户不知道该选哪个，等于没做。
 */

export interface SkillSpec {
  id: string;
  name: string;
  icon: string;
  desc: string;
  /** 该技能允许调用的只读工具（顺序即提示词里的顺序） */
  tools: ToolName[];
  /** 追加到系统提示词的作业要求 */
  prompt: string;
  /** 首屏示例问题（点一下就能问） */
  examples: string[];
}

export const SKILLS: SkillSpec[] = [
  {
    id: 'general',
    name: '通用问答',
    icon: '💬',
    desc: '什么都能问：积压、字段、工时、规则。工具全开，但只读。',
    tools: ['pending_queue', 'find_drawing', 'drawing_fields', 'card_summary', 'step_gaps', 'rule_lookup', 'usage_summary'],
    prompt: '按用户问题自行决定查哪张表；一次只查一个工具，查完再决定是否还需要。',
    examples: [
      '现在各签审关积压多少张卡？',
      'FLG-001 这张图的字段抽到了什么？有没有低置信的？',
      '有哪些卡缺单件工时，不能提交？',
      'R05 这条规则是怎么规定的？',
    ],
  },
  {
    id: 'queue',
    name: '签审积压',
    icon: '📋',
    desc: '只看四关待办与卡状态分布，用来判断今天先找谁。',
    tools: ['pending_queue'],
    prompt: '只回答积压与状态分布；要指出"哪一关是瓶颈"，并给出该关的角色名（文控/工艺复核/质量/主管）。不要猜卡号。',
    examples: ['现在各签审关积压多少张卡？', '卡在各状态上怎么分布，卡在哪一步最多？'],
  },
  {
    id: 'gaps',
    name: '缺项体检',
    icon: '🧭',
    desc: '找缺工时、缺依据的工序，回答"这批卡为什么不能提交"。',
    tools: ['step_gaps', 'card_summary', 'pending_queue'],
    prompt: '重点说清缺什么、缺多少、在哪张卡上；按"阻断 → 警告"排序；不要建议直接补默认值。',
    examples: ['有哪些卡缺单件工时，不能提交？', '哪张卡的无依据工序最多？'],
  },
  {
    id: 'rules',
    name: '规则口径',
    icon: '📐',
    desc: '只讲规则怎么规定、严重级别是什么，不评价这张卡对不对。',
    tools: ['rule_lookup'],
    prompt: '只引用规则原文（rule_code / name / message / hint / source），不要替工艺员判断某张卡是否合规——那是人的职责。',
    examples: ['R05 这条规则是怎么规定的？', '哪些规则是 block 级别？'],
  },
  {
    id: 'cost',
    name: '用量与成本',
    icon: '💹',
    desc: '看模型调用次数、token、花费，支持按天看。',
    tools: ['usage_summary'],
    prompt: '给出调用次数、token、美元成本与最贵的任务类型；数据只来自 ai_logs，不要估算。',
    examples: ['今天模型花了多少钱？', '最近 7 天各任务的调用量是多少？'],
  },
];

export function getSkill(id: string): SkillSpec {
  return SKILLS.find((s) => s.id === id) ?? SKILLS[0];
}
