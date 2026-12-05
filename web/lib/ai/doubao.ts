import { opt, num } from '@/lib/env';

/**
 * 豆包（火山方舟 ARK）视觉/文本调用封装。
 *
 * 为什么单独一个文件：
 *   deepseek.ts 走的是「纯文本 chat」，而图纸抽取真正需要的是「看图」——
 *   把整张图直接给模型，才可能读出不写文字的密封面（FF/RF）、视图布局与标注引线。
 *   OCR+文本链路在这类"几何即语义"的字段上必然 0 分（见 版式泛化_对照实验.md）。
 *
 * 协议：方舟兼容 OpenAI /chat/completions，多模态用 content 数组 + image_url(data:base64)。
 * 环境变量（任一即可，ARK_* 优先，便于和 sync 脚本统一）：
 *   ARK_API_KEY / DOUBAO_API_KEY
 *   ARK_BASE_URL / DOUBAO_BASE_URL  默认 https://ark.cn-beijing.volces.com/api/v3
 *   ARK_VISION_MODEL / DOUBAO_VISION_MODEL  默认 doubao-seed-2-1-lite-260915
 *   ARK_THINKING   disabled（默认，关掉深度思考省钱）/ enabled / omit（模型不支持该参数时不传）
 *   DOUBAO_TIMEOUT_MS 默认 90000（视觉比文本慢）
 */

export const DOUBAO_BASE_DEFAULT = 'https://ark.cn-beijing.volces.com/api/v3';
export const DOUBAO_VISION_MODEL_DEFAULT = 'doubao-seed-2-1-lite-260915';

export interface VisionUsage {
  prompt_tokens: number;
  completion_tokens: number;
}

export interface VisionResult {
  content: string;
  model: string;
  usage: VisionUsage;
  latencyMs: number;
}

export class DoubaoError extends Error {
  status: number;
  hint?: string;
  constructor(message: string, status = 0, hint?: string) {
    super(message);
    this.name = 'DoubaoError';
    this.status = status;
    this.hint = hint;
  }
}

export function doubaoKey(): string {
  return (opt('ARK_API_KEY', '') || opt('DOUBAO_API_KEY', '') || '').trim();
}

export function doubaoBase(): string {
  return (opt('ARK_BASE_URL', '') || opt('DOUBAO_BASE_URL', '') || DOUBAO_BASE_DEFAULT).replace(/\/+$/, '');
}

export function doubaoVisionModel(): string {
  return opt('ARK_VISION_MODEL', '') || opt('DOUBAO_VISION_MODEL', '') || DOUBAO_VISION_MODEL_DEFAULT;
}

export function doubaoTextModel(): string {
  return opt('ARK_TEXT_MODEL', '') || opt('DOUBAO_TEXT_MODEL', '') || doubaoVisionModel();
}

/** 给页面用的状态：不暴露 key，只说"有没有、用哪个模型、打到哪个地址" */
export function doubaoStatus() {
  const key = doubaoKey();
  return {
    configured: key.length > 0,
    provider: '豆包 · 火山方舟',
    base: doubaoBase(),
    visionModel: doubaoVisionModel(),
    textModel: doubaoTextModel(),
    keyHint: key ? `${key.slice(0, 4)}****${key.slice(-4)}` : null,
  };
}

function errText(t: string): string {
  try {
    const j = JSON.parse(t);
    return j?.error?.message ?? j?.message ?? t.slice(0, 300);
  } catch {
    return t.slice(0, 300);
  }
}

async function chat(args: {
  content: unknown;
  temperature: number;
  maxTokens?: number;
  model?: string;
}): Promise<VisionResult> {
  const key = doubaoKey();
  if (!key) {
    throw new DoubaoError(
      '还没配豆包 key（ARK_API_KEY）',
      0,
      '在 web/.env.local 里加 ARK_API_KEY=... 后重启；没有 key 时请用「OCR+规则」通道，不要假装豆包已接入。'
    );
  }
  const model = args.model ?? doubaoVisionModel();
  const timeoutMs = num('DOUBAO_TIMEOUT_MS', 90000);
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  // 2.x / 1.6-vision 这类「深度思考」模型默认开机就思考，思维链按输出 token 计费。
  // 图纸抽取只要照抄图面数值，不需要推理，默认关掉；想开就设 ARK_THINKING=enabled。
  // 遇上不支持该参数的模型（如 1.5-vision-pro），设 ARK_THINKING=omit 不传这个字段。
  const thinking = (opt('ARK_THINKING', 'disabled') || 'disabled').trim().toLowerCase();
  const payload: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: '你是严谨的机械图纸信息抽取器。只输出 JSON，不解释。' },
      { role: 'user', content: args.content },
    ],
    temperature: args.temperature,
    max_tokens: args.maxTokens ?? 6000,
    response_format: { type: 'json_object' },
    stream: false,
  };
  if (thinking !== 'omit' && thinking !== 'off') {
    payload.thinking = { type: thinking === 'enabled' ? 'enabled' : 'disabled' };
  }

  let res: Response;
  try {
    res = await fetch(`${doubaoBase()}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    const err = e as Error;
    if (err.name === 'AbortError') throw new DoubaoError(`豆包超时（${timeoutMs} ms）`, 0, '视觉大图较慢，可调 DOUBAO_TIMEOUT_MS 或先压图');
    throw new DoubaoError(`豆包连接失败：${err.message}`, 0, '检查本机网络/代理，或 base_url 是否写对（方舟默认 https://ark.cn-beijing.volces.com/api/v3）');
  }
  clearTimeout(timer);
  const text = await res.text();
  // 读完 body 再计时：fetch 只等到响应头，先算会把整段生成记成几百毫秒。
  const latencyMs = Date.now() - started;

  if (!res.ok) {
    const msg = errText(text);
    const hint =
      res.status === 401
        ? 'key 无效或没开通该模型：去方舟控制台确认 API Key 与「开通管理」里的视觉模型'
        : res.status === 404
          ? '模型 ID 不对：把 ARK_VISION_MODEL 换成控制台里的推理接入点 ID（ep-xxxx）或模型名'
          : res.status === 400 && /thinking/i.test(msg)
            ? '该模型不认 thinking 参数：在 .env.local 设 ARK_THINKING=omit 后重启'
            : res.status === 429
            ? '限流/余额不足：检查方舟账户余额与并发限制'
            : undefined;
    throw new DoubaoError(`豆包 HTTP ${res.status}：${msg}`, res.status, hint);
  }

  let body: { choices?: { message?: { content?: string } }[]; usage?: VisionUsage; model?: string };
  try {
    body = JSON.parse(text);
  } catch {
    throw new DoubaoError('豆包返回的不是 JSON');
  }
  const content = body.choices?.[0]?.message?.content ?? '';
  if (!content.trim()) throw new DoubaoError('豆包返回空内容');

  return {
    content,
    model: body.model ?? model,
    usage: {
      prompt_tokens: body.usage?.prompt_tokens ?? 0,
      completion_tokens: body.usage?.completion_tokens ?? 0,
    },
    latencyMs,
  };
}

/** 看图 + 文字指令，要求返回 JSON 字符串 */
export async function visionJSON(args: {
  prompt: string;
  images: string[]; // data:image/png;base64,... 或公网 https 图片地址
  temperature?: number;
  maxTokens?: number;
}): Promise<VisionResult> {
  const content = [
    { type: 'text', text: args.prompt },
    ...args.images.map((url) => ({ type: 'image_url', image_url: { url } })),
  ];
  return chat({ content, temperature: args.temperature ?? 0.1, maxTokens: args.maxTokens });
}

/** 纯文字（Agent 解释字段、生成复核意见用） */
export async function textJSON(args: {
  prompt: string;
  temperature?: number;
  maxTokens?: number;
}): Promise<VisionResult> {
  return chat({
    content: [{ type: 'text', text: args.prompt }],
    temperature: args.temperature ?? 0.2,
    maxTokens: args.maxTokens ?? 1500,
    model: doubaoTextModel(),
  });
}
