import { num, opt } from '@/lib/env';
import {
  doubaoStatus,
  visionJSON as arkVisionJSON,
  DoubaoError,
  type VisionResult,
} from './doubao';

/**
 * 视觉通道统一入口：DeepSeek 多模态优先，火山方舟（豆包）作为备选。
 *
 * 为什么要这一层：
 *   原先 /extract 直接绑死方舟 ARK_*，方舟一欠费，整条「整图直读」链路就 401/403，
 *   而同一时间 DeepSeek 是好的。视觉能力不该和某一家账户余额绑在一起。
 *
 * 选择规则（AI_VISION_PROVIDER）：
 *   deepseek → 强制 DeepSeek 多模态
 *   ark      → 强制火山方舟
 *   留空     → 配了 DEEPSEEK_API_KEY 就用 DeepSeek，否则回落到方舟（旧行为）
 *
 * DeepSeek 侧协议与方舟同为 OpenAI 兼容 /chat/completions，图片用 data:image/...;base64。
 * 实测：deepseek-chat / deepseek-flash 都能读图；deepseek-flash 是思考模型，
 * 有时只返回 reasoning_content、content 为空——所以空 content 时回落到 reasoning_content，
 * 再空才算失败（不能把「模型只在思考」当成「没读出东西」）。
 */

export type VisionProvider = 'deepseek' | 'ark';

export class VisionError extends Error {
  status: number;
  hint?: string;
  constructor(message: string, status = 0, hint?: string) {
    super(message);
    this.name = 'VisionError';
    this.status = status;
    this.hint = hint;
  }
}

function deepseekKey(): string {
  return (opt('DEEPSEEK_API_KEY', '') || '').trim();
}

function deepseekBase(): string {
  return (opt('DEEPSEEK_BASE_URL', 'https://api.deepseek.com') || 'https://api.deepseek.com').replace(/\/+$/, '');
}

function deepseekVisionModel(): string {
  return (opt('DEEPSEEK_VISION_MODEL', '') || '').trim() || 'deepseek-chat';
}

export function visionProvider(): VisionProvider {
  const prefer = (opt('AI_VISION_PROVIDER', '') || '').trim().toLowerCase();
  if (prefer === 'ark' || prefer === 'doubao') return 'ark';
  if (prefer === 'deepseek') return 'deepseek';
  return deepseekKey() ? 'deepseek' : 'ark';
}

/** 给页面用的状态：不暴露 key，只说「用哪家、哪个模型、通没通」 */
export function visionStatus() {
  const provider = visionProvider();
  if (provider === 'deepseek') {
    const key = deepseekKey();
    return {
      configured: key.length > 0,
      provider: 'DeepSeek 多模态',
      base: deepseekBase(),
      visionModel: deepseekVisionModel(),
      textModel: opt('DEEPSEEK_MODEL', 'deepseek-chat'),
      keyHint: key ? `${key.slice(0, 4)}****${key.slice(-4)}` : null,
      fallback: '火山方舟（豆包）',
    };
  }
  const s = doubaoStatus();
  return { ...s, fallback: 'DeepSeek 多模态' };
}

function errText(t: string): string {
  try {
    const j = JSON.parse(t);
    return j?.error?.message ?? j?.message ?? t.slice(0, 300);
  } catch {
    return t.slice(0, 300);
  }
}

async function deepseekVisionJSON(args: {
  prompt: string;
  images: string[];
  temperature?: number;
  maxTokens?: number;
}): Promise<VisionResult> {
  const key = deepseekKey();
  if (!key) {
    throw new VisionError(
      'DeepSeek 未配置：缺少 DEEPSEEK_API_KEY',
      0,
      '在 web/.env.local 里补 DEEPSEEK_API_KEY，或把 AI_VISION_PROVIDER 设为 ark 走方舟'
    );
  }
  const model = deepseekVisionModel();
  const timeoutMs = num('DEEPSEEK_VISION_TIMEOUT_MS', 120000);
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  const content = [
    { type: 'text', text: args.prompt },
    ...args.images.map((url) => ({ type: 'image_url', image_url: { url } })),
  ];

  let res: Response;
  try {
    res = await fetch(`${deepseekBase()}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: '你是严谨的机械图纸信息抽取器。只输出 JSON，不解释。' },
          { role: 'user', content },
        ],
        temperature: args.temperature ?? 0.1,
        max_tokens: args.maxTokens ?? 6000,
        response_format: { type: 'json_object' },
        stream: false,
      }),
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    const err = e as Error;
    if (err.name === 'AbortError') {
      throw new VisionError(`DeepSeek 视觉超时（${timeoutMs} ms）`, 0, '大图较慢，可调 DEEPSEEK_VISION_TIMEOUT_MS 或先压图');
    }
    throw new VisionError(`DeepSeek 视觉连接失败：${err.message}`);
  }
  clearTimeout(timer);
  const text = await res.text();
  // 耗时必须在读完 body 之后算：fetch 在收到响应头时就返回了，模型还在往流里写 token。
  // 先算会把 10 s 的生成记成 150 ms（早期 ai_logs 里的假快就是这么来的）。
  const latencyMs = Date.now() - started;

  if (!res.ok) {
    const msg = errText(text);
    const hint =
      res.status === 401
        ? 'key 无效：去 DeepSeek 控制台确认 API Key'
        : res.status === 402 || /balance|quota|insufficient/i.test(msg)
          ? 'DeepSeek 余额不足'
          : res.status === 404
            ? '模型名不对：确认 DEEPSEEK_VISION_MODEL（可用 deepseek-chat / deepseek-flash）'
            : res.status === 400 && /image/i.test(msg)
              ? '图片没被接受：确认是 data:image/...;base64 形式，且体积 < 8 MB'
              : undefined;
    throw new VisionError(`DeepSeek 视觉 HTTP ${res.status}：${msg}`, res.status, hint);
  }

  let body: {
    choices?: { message?: { content?: string | null; reasoning_content?: string | null } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
    model?: string;
  };
  try {
    body = JSON.parse(text);
  } catch {
    throw new VisionError('DeepSeek 返回的不是 JSON');
  }

  const msg = body.choices?.[0]?.message;
  const raw = (msg?.content ?? '').trim() || (msg?.reasoning_content ?? '').trim();
  if (!raw) throw new VisionError('DeepSeek 返回空内容');

  return {
    content: raw,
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
  images: string[];
  temperature?: number;
  maxTokens?: number;
}): Promise<VisionResult> {
  const provider = visionProvider();
  try {
    return provider === 'deepseek'
      ? await deepseekVisionJSON(args)
      : await arkVisionJSON(args);
  } catch (e) {
    // 把两家的错误类型收敛成一种，路由层只需要认 VisionError
    if (e instanceof VisionError) throw e;
    const err = e as DoubaoError;
    throw new VisionError(err.message, err.status, err.hint);
  }
}

/** 视觉来源标签：写进 drawing_fields.review_note，读侧据此显示「谁读的图」 */
export function visionSourceLabel(): string {
  return visionProvider() === 'deepseek' ? 'DeepSeek视觉直读' : '豆包视觉直读';
}
