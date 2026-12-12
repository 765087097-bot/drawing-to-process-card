import { supabaseAdmin } from '@/lib/supabase/server';

/**
 * 写 ai_logs：每一次 AI / OCR 调用都必须留一行。
 * 为什么强制记：① 评审要能算单张图纸成本；② 出问题要能复现当时的确切输入；
 * ③ 工艺员问"这条结论哪来的"时能指回日志。
 *
 * 记账失败不影响主流程（日志是旁路），但会把错误打印到服务端控制台，
 * 避免"静默丢日志"导致成本与追溯断链。
 */

export type AiProvider = 'deepseek' | 'paddleocr' | 'vlm' | 'local_rule' | 'bailian' | 'ark';
export type AiTask = 'ocr' | 'extract' | 'judge' | 'generate' | 'validate' | 'embed' | 'chat';
export type AiStatus = 'success' | 'error' | 'timeout' | 'rate_limited';

export interface AiLogInput {
  traceId?: string;
  drawingId?: string | null;
  cardId?: string | null;
  provider: AiProvider;
  model?: string;
  task: AiTask;
  promptTokens?: number;
  completionTokens?: number;
  latencyMs?: number;
  costUsd?: number | null;
  request?: unknown;
  response?: unknown;
  status?: AiStatus;
  errorMessage?: string;
}

/** DeepSeek 官方 deepseek-chat 价（美元 / 百万 tokens），可用环境变量覆盖 */
const PRICE_IN = Number(process.env.DEEPSEEK_PRICE_IN_PER_M ?? '0.27');
const PRICE_OUT = Number(process.env.DEEPSEEK_PRICE_OUT_PER_M ?? '1.10');

export function estimateCost(promptTokens = 0, completionTokens = 0): number {
  const usd =
    (promptTokens / 1_000_000) * PRICE_IN + (completionTokens / 1_000_000) * PRICE_OUT;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

export async function logAi(input: AiLogInput): Promise<string | null> {
  try {
    const db = supabaseAdmin();
    const { data, error } = await db
      .from('ai_logs')
      .insert({
        trace_id: input.traceId ?? null,
        drawing_id: input.drawingId ?? null,
        card_id: input.cardId ?? null,
        provider: input.provider,
        model: input.model ?? null,
        task: input.task,
        prompt_tokens: input.promptTokens ?? null,
        completion_tokens: input.completionTokens ?? null,
        latency_ms: input.latencyMs ?? null,
        cost_usd: input.costUsd ?? null,
        request: input.request ?? null,
        response: input.response ?? null,
        status: input.status ?? 'success',
        error_message: input.errorMessage ?? null,
      })
      .select('id')
      .single();

    if (error) {
      console.error('[ai_logs] 写入失败：', error.message);
      return null;
    }
    return data.id as string;
  } catch (e) {
    console.error('[ai_logs] 写入异常：', (e as Error).message);
    return null;
  }
}
