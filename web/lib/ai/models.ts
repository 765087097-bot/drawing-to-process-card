import { opt } from '@/lib/env';

/**
 * 可选模型清单（唯一事实来源）
 *
 * 原则：**不列出调不通的模型**。可选的前提是本机/线上真的配齐了 key、base、model，
 * 并且我们知道失败时该说什么。否则用户选了一个必然 502 的模型，只会怀疑系统坏了。
 *
 * 现状（2026-12-12 实测）：
 *   · DeepSeek：deepseek-chat / deepseek-reasoner 均返回 200，余额 6.75 CNY；
 *   · 火山方舟（豆包）：ARK_BASE_URL / ARK_TEXT_MODEL 未配置（.env.local 里为空），
 *     且历史上有欠费记录 —— 所以只在两个变量都配齐时才出现在列表里，否则显示"未配置"。
 */

export type ModelProvider = 'deepseek' | 'ark';

export interface ModelSpec {
  id: string;
  label: string;
  provider: ModelProvider;
  /** 展示用：这家模型擅长什么、慢在哪 */
  note: string;
  speed: '快' | '慢';
  /** 美元 / 百万 tokens，用于前端提示与成本预估兜底 */
  priceIn: number;
  priceOut: number;
  /** 真实请求时用的 model 名（区别于 id） */
  resolveModel: () => string;
  configured: boolean;
  /** configured=false 时给用户看的理由 */
  reason?: string;
}

const deepseekBase = () => (opt('DEEPSEEK_BASE_URL', 'https://api.deepseek.com') || '').replace(/\/+$/, '');
const arkBase = () => (opt('ARK_BASE_URL', '') || '').replace(/\/+$/, '');
const arkModel = () => (opt('ARK_TEXT_MODEL', '') || opt('ARK_MODEL', '') || '').trim();

export function listModels(): ModelSpec[] {
  const dsKey = Boolean((opt('DEEPSEEK_API_KEY', '') || '').trim());
  const dsModel = (opt('DEEPSEEK_MODEL', 'deepseek-chat') || 'deepseek-chat').trim();
  const arkKey = Boolean((opt('ARK_API_KEY', '') || '').trim());
  const arkOk = arkKey && Boolean(arkBase()) && Boolean(arkModel());

  const models: ModelSpec[] = [
    {
      id: 'deepseek-chat',
      label: 'DeepSeek V3',
      provider: 'deepseek',
      note: '日常问答默认；响应快、成本低，复杂推理会浅一些',
      speed: '快',
      priceIn: 0.27,
      priceOut: 1.1,
      resolveModel: () => dsModel,
      configured: dsKey,
      reason: dsKey ? undefined : 'DEEPSEEK_API_KEY 未配置',
    },
    {
      id: 'deepseek-reasoner',
      label: 'DeepSeek R1',
      provider: 'deepseek',
      note: '先推理再作答；多步核对、口径权衡更稳，但慢 2–4 倍、token 更贵',
      speed: '慢',
      priceIn: 0.55,
      priceOut: 2.19,
      resolveModel: () => 'deepseek-reasoner',
      configured: dsKey,
      reason: dsKey ? undefined : 'DEEPSEEK_API_KEY 未配置',
    },
    {
      id: 'ark-doubao',
      label: '豆包（方舟）',
      provider: 'ark',
      note: '同厂模型；需 ARK_BASE_URL + ARK_TEXT_MODEL 配齐。方舟欠费时会直接报错',
      speed: '快',
      priceIn: 0.8,
      priceOut: 2.0,
      resolveModel: () => arkModel(),
      configured: arkOk,
      reason: arkOk ? undefined : '方舟未配置（ARK_BASE_URL / ARK_TEXT_MODEL 为空）或未充值',
    },
  ];

  return models;
}

export function getModel(id: string): ModelSpec {
  const all = listModels();
  return all.find((m) => m.id === id) ?? all[0];
}

export function exportModelSpecs() {
  return listModels().map(({ resolveModel, ...rest }) => rest);
}
