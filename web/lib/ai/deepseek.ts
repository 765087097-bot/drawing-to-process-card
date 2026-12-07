import { need, opt, num } from '@/lib/env';

/**
 * DeepSeek 调用封装。
 * 只做三件事：拼请求、超时控制、返回 usage。审计写库交给 logAi()，
 * 这样"调用"与"记账"分开，任何一处漏记都能在 code review 时看出来。
 */

export interface ChatUsage {
  prompt_tokens: number;
  completion_tokens: number;
}

export interface ChatResult {
  content: string;
  model: string;
  usage: ChatUsage;
  latencyMs: number;
  /** 'stop' = 正常收尾；'length' = 撞上 max_tokens 被截断，调用方据此判断 JSON 不完整 */
  finishReason?: string | null;
}

export class DeepSeekError extends Error {
  status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.name = 'DeepSeekError';
    this.status = status;
  }
}

export async function chatJSON(args: {
  system: string;
  user: string;
  temperature: number;
  /** 抽取类任务给足空间：尺寸多的图纸 JSON 会到 3–4k tokens */
  maxTokens?: number;
}): Promise<ChatResult> {
  // 厂商可切换：默认「配了 ARK_* 就走火山方舟（豆包），否则走 DeepSeek」，
  // 但这条隐式规则会在方舟欠费/密钥失效时把整条链路带走——所以给一个显式开关：
  //   AI_CHAT_PROVIDER=deepseek → 强制走 DeepSeek；=ark → 强制走方舟；留空 = 旧行为。
  // 视觉抽取（doubao-extract）仍走 ARK_*，两者互不影响。
  const prefer = (opt('AI_CHAT_PROVIDER', '') || '').trim().toLowerCase();
  const useArk = prefer === 'ark' ? true : prefer === 'deepseek' ? false : Boolean((opt('ARK_API_KEY') || '').trim());
  const base = (useArk ? opt('ARK_BASE_URL', 'https://ark.cn-beijing.volces.com/api/v3') : opt('DEEPSEEK_BASE_URL', 'https://api.deepseek.com')).replace(/\/+$/, '');
  const model = useArk ? opt('ARK_MODEL', opt('DEEPSEEK_MODEL', 'deepseek-chat')) : opt('DEEPSEEK_MODEL', 'deepseek-chat');
  const provider = opt('AI_LABEL', useArk ? '豆包' : 'DeepSeek');
  const timeoutMs = num('DEEPSEEK_TIMEOUT_MS', 60000);
  const started = Date.now();

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${useArk ? (opt('ARK_API_KEY') || '').trim() || need('DEEPSEEK_API_KEY') : need('DEEPSEEK_API_KEY')}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: args.system },
          { role: 'user', content: args.user },
        ],
        temperature: args.temperature,
        max_tokens: args.maxTokens ?? 4096,
        response_format: { type: 'json_object' },
        stream: false,
      }),
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    const err = e as Error;
    if (err.name === 'AbortError') {
      throw new DeepSeekError(`${provider} 超时（${timeoutMs} ms）`);
    }
    throw new DeepSeekError(`${provider} 连接失败：${err.message}`);
  }
  clearTimeout(timer);

  const text = await res.text();
  // fetch 在响应头到达时就 resolve，body 还在流式写；提前计时会把 20 s 的生成记成 100 ms。
  const latencyMs = Date.now() - started;

  if (!res.ok) {
    let msg = text.slice(0, 300);
    try {
      const j = JSON.parse(text);
      msg = j?.error?.message ?? msg;
    } catch {
      /* 保持原始文本 */
    }
    throw new DeepSeekError(`${provider} HTTP ${res.status}：${msg}`, res.status);
  }

  let body: {
    choices?: { message?: { content?: string }; finish_reason?: string }[];
    usage?: ChatUsage;
    model?: string;
  };
  try {
    body = JSON.parse(text);
  } catch {
    throw new DeepSeekError('DeepSeek 返回的不是 JSON');
  }

  const content = body.choices?.[0]?.message?.content ?? '';
  if (!content.trim()) {
    throw new DeepSeekError('DeepSeek 返回空内容');
  }

  return {
    content,
    model: body.model ?? model,
    usage: {
      prompt_tokens: body.usage?.prompt_tokens ?? 0,
      completion_tokens: body.usage?.completion_tokens ?? 0,
    },
    latencyMs,
    finishReason: body.choices?.[0]?.finish_reason ?? null,
  };
}
