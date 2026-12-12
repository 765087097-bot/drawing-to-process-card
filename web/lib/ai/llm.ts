import { need, num } from '@/lib/env';
import type { ChatResult } from '@/lib/ai/deepseek';
import { DeepSeekError } from '@/lib/ai/deepseek';
import { getModel, type ModelSpec } from '@/lib/ai/models';

/**
 * 统一的多模型调用入口。
 *
 * 为什么单独一层：
 *   1. 换模型不能让上层重写一遍解析、超时、错误处理；
 *   2. R1（reasoner）不支持 response_format=json_object，必须靠提示词约束 + 宽松解析；
 *   3. 每个模型的价格不同，成本必须按"实际用的那个模型"算，不能全按 DeepSeek 价。
 *
 * 失败语义保持与 chatJSON 一致：抛 DeepSeekError，message 里带厂商名和 HTTP 状态，
 * 让页面能把"谁失败了、失败在哪一步"直接说给用户。
 */

export interface LlmRequest {
  modelId: string;
  system: string;
  user: string;
  temperature?: number;
  maxTokens?: number;
  /** R1 不支持 json_object，这里传入也会被忽略 */
  json?: boolean;
}

function stripFences(s: string): string {
  const t = s.trim();
  const m = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  return m ? m[1].trim() : t;
}

/** 宽松解析：剥掉 ```json 围栏，再取第一个 { 到最后一个 } 之间的内容 */
export function parseJsonLoose(raw: string): Record<string, unknown> | null {
  const text = stripFences(raw);
  const tryParse = (s: string) => {
    try {
      const v = JSON.parse(s);
      return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const direct = tryParse(text);
  if (direct) return direct;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) return tryParse(text.slice(start, end + 1));
  return null;
}

async function callOpenAICompatible(args: {
  base: string;
  key: string;
  model: string;
  system: string;
  user: string;
  temperature: number;
  maxTokens: number;
  json: boolean;
  label: string;
  /** R1 这类推理模型不吃 response_format，也不吃 temperature<1 的调节 */
  reasoning?: boolean;
}): Promise<ChatResult> {
  const timeoutMs = num('DEEPSEEK_TIMEOUT_MS', 60000);
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  const payload: Record<string, unknown> = {
    model: args.model,
    messages: [
      { role: 'system', content: args.system },
      { role: 'user', content: args.user },
    ],
    max_tokens: args.maxTokens,
    stream: false,
  };
  if (!args.reasoning) {
    payload.temperature = args.temperature;
    if (args.json) payload.response_format = { type: 'json_object' };
  }

  let res: Response;
  try {
    res = await fetch(`${args.base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${args.key}` },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    const err = e as Error;
    if (err.name === 'AbortError') throw new DeepSeekError(`${args.label} 超时（${timeoutMs} ms）`);
    throw new DeepSeekError(`${args.label} 连接失败：${err.message}`);
  }
  clearTimeout(timer);

  const text = await res.text();
  const latencyMs = Date.now() - started;

  if (!res.ok) {
    let msg = text.slice(0, 300);
    try {
      msg = JSON.parse(text)?.error?.message ?? msg;
    } catch {
      /* 保留原文 */
    }
    throw new DeepSeekError(`${args.label} HTTP ${res.status}：${msg}`, res.status);
  }

  let body: {
    choices?: { message?: { content?: string; reasoning_content?: string }; finish_reason?: string }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
    model?: string;
  };
  try {
    body = JSON.parse(text);
  } catch {
    throw new DeepSeekError(`${args.label} 返回的不是 JSON`);
  }

  const content = body.choices?.[0]?.message?.content ?? '';
  if (!content.trim()) {
    const hadReasoning = Boolean(body.choices?.[0]?.message?.reasoning_content);
    throw new DeepSeekError(
      hadReasoning
        ? `${args.label} 只输出了推理过程、没有给出结论（max_tokens 太小或问题太长），请重试或改用 V3`
        : `${args.label} 返回空内容`
    );
  }

  return {
    content,
    model: body.model ?? args.model,
    usage: {
      prompt_tokens: body.usage?.prompt_tokens ?? 0,
      completion_tokens: body.usage?.completion_tokens ?? 0,
    },
    latencyMs,
    finishReason: body.choices?.[0]?.finish_reason ?? null,
  };
}

export async function chatWithModel(req: LlmRequest): Promise<ChatResult & { spec: ModelSpec }> {
  const spec = getModel(req.modelId);
  if (!spec.configured) {
    throw new DeepSeekError(`「${spec.label}」不可用：${spec.reason ?? '未配置'}`);
  }
  const maxTokens = req.maxTokens ?? (spec.id === 'deepseek-reasoner' ? 3200 : 2000);
  const temperature = req.temperature ?? 0;

  if (spec.provider === 'ark') {
    const key = need('ARK_API_KEY');
    const bu = (process.env.ARK_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3').replace(/\/+$/, '');
    const r = await callOpenAICompatible({
      base: bu,
      key,
      model: spec.resolveModel(),
      system: req.system,
      user: req.user,
      temperature,
      maxTokens,
      json: req.json !== false,
      label: '豆包',
    });
    return { ...r, spec };
  }

  const key = need('DEEPSEEK_API_KEY');
  const bu = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
  const isReasoner = spec.id === 'deepseek-reasoner';
  const r = await callOpenAICompatible({
    base: bu,
    key,
    model: spec.resolveModel(),
    system: req.system,
    user: req.user,
    temperature,
    maxTokens,
    // R1 不支持 json 模式：传了会 400，所以靠提示词 + parseJsonLoose 兜
    json: !isReasoner,
    label: isReasoner ? 'DeepSeek R1' : 'DeepSeek V3',
    reasoning: isReasoner,
  });
  return { ...r, spec };
}

/** 按模型单价算美元成本（比 log.ts 的固定 DeepSeek 价更准） */
export function costOf(spec: ModelSpec, promptTokens = 0, completionTokens = 0): number {
  const usd =
    (promptTokens / 1_000_000) * spec.priceIn + (completionTokens / 1_000_000) * spec.priceOut;
  return Math.round(usd * 1_000_000) / 1_000_000;
}
