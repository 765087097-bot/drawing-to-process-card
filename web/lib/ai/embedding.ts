import { need, opt, num } from '@/lib/env';
import { logAi } from '@/lib/ai/log';

/**
 * 向量化（阿里百炼 text-embedding-v3，OpenAI 兼容接口）。
 *
 * 用途只有一个：把「图纸摘要」变成向量，去 pgvector 里找同材料、同结构的
 * 历史工序卡，作为生成的少数示例。它不参与抽取，也不决定任何业务结论，
 * 所以这里失败只降级、不阻断——生成会退回结构化检索（见 lib/process/similar.ts）。
 *
 * 为什么错误要单独分类：
 *   AccessDenied.Unpurchased（账号没开通模型）和超时、限流是完全不同的事，
 *   前者必须让使用者看到"去开通"，后者重试即可。混成一句"调用失败"会浪费排查时间。
 */

const BATCH = 10; // 百炼单次请求最多 10 条文本

export class EmbeddingError extends Error {
  code: string;
  constructor(message: string, code = 'EMBED_ERROR') {
    super(message);
    this.name = 'EmbeddingError';
    this.code = code;
  }
}

export interface EmbedContext {
  traceId?: string;
  drawingId?: string | null;
}

export interface EmbedResult {
  vectors: number[][];
  model: string;
  latencyMs: number;
  dim: number;
}

function classify(code: string | undefined, message: string): string {
  if (!code) return 'EMBED_ERROR';
  if (code.includes('AccessDenied') || /unpurchased|eligible/i.test(message)) return 'NOT_PURCHASED';
  if (code.includes('Throttling') || /rate limit/i.test(message)) return 'RATE_LIMITED';
  return code;
}

export async function embedTexts(texts: string[], ctx: EmbedContext = {}): Promise<EmbedResult> {
  if (texts.length === 0) {
    return { vectors: [], model: opt('EMBEDDING_MODEL', 'text-embedding-v3'), latencyMs: 0, dim: 0 };
  }

  const base = opt('EMBEDDING_BASE_URL', 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(
    /\/+$/,
    ''
  );
  const model = opt('EMBEDDING_MODEL', 'text-embedding-v3');
  const dim = Math.round(num('EMBEDDING_DIM', 1024));
  const key = need('EMBEDDING_API_KEY');
  const started = Date.now();

  const vectors: number[][] = [];
  let totalTokens = 0;

  for (let i = 0; i < texts.length; i += BATCH) {
    const chunk = texts.slice(i, i + BATCH);
    let res: Response;
    try {
      res = await fetch(`${base}/embeddings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, input: chunk, dimensions: dim, encoding_format: 'float' }),
      });
    } catch (e) {
      const msg = `百炼 embedding 连接失败：${(e as Error).message}`;
      await logAi({
        traceId: ctx.traceId,
        drawingId: ctx.drawingId,
        provider: 'bailian',
        model,
        task: 'embed',
        latencyMs: Date.now() - started,
        request: { count: texts.length, model, dim },
        status: 'error',
        errorMessage: msg,
      });
      throw new EmbeddingError(msg, 'NETWORK');
    }

    const text = await res.text();
    let body: {
      data?: { index?: number; embedding?: number[] }[];
      usage?: { total_tokens?: number };
      error?: { message?: string; code?: string };
    } = {};
    try {
      body = JSON.parse(text);
    } catch {
      /* 下面统一按错误处理 */
    }

    if (!res.ok) {
      const raw = body.error?.message ?? text.slice(0, 300);
      const code = classify(body.error?.code, raw);
      const hint =
        code === 'NOT_PURCHASED'
          ? '百炼账号未开通该 embedding 模型：请在百炼控制台「模型广场」开通 text-embedding-v3，或换成已开通的模型'
          : raw;
      const msg = `百炼 embedding 调用失败（HTTP ${res.status}）：${hint}`;
      await logAi({
        traceId: ctx.traceId,
        drawingId: ctx.drawingId,
        provider: 'bailian',
        model,
        task: 'embed',
        latencyMs: Date.now() - started,
        request: { count: texts.length, model, dim, batch: chunk.length },
        response: body,
        status: code === 'RATE_LIMITED' ? 'rate_limited' : 'error',
        errorMessage: msg,
      });
      throw new EmbeddingError(msg, code);
    }

    const data = body.data ?? [];
    if (data.length !== chunk.length) {
      const msg = `百炼 embedding 返回条数不符：请求 ${chunk.length} 条，返回 ${data.length} 条`;
      await logAi({
        traceId: ctx.traceId,
        drawingId: ctx.drawingId,
        provider: 'bailian',
        model,
        task: 'embed',
        latencyMs: Date.now() - started,
        status: 'error',
        errorMessage: msg,
      });
      throw new EmbeddingError(msg, 'BAD_RESPONSE');
    }

    // 兼容接口不保证顺序，按 index 回填
    const ordered = [...data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    for (const d of ordered) {
      const v = d.embedding ?? [];
      if (v.length !== dim) {
        const msg = `百炼 embedding 维度为 ${v.length}，与库表 vector(${dim}) 不一致`;
        await logAi({
          traceId: ctx.traceId,
          drawingId: ctx.drawingId,
          provider: 'bailian',
          model,
          task: 'embed',
          latencyMs: Date.now() - started,
          status: 'error',
          errorMessage: msg,
        });
        throw new EmbeddingError(msg, 'DIM_MISMATCH');
      }
      vectors.push(v);
    }
    totalTokens += body.usage?.total_tokens ?? 0;
  }

  const latencyMs = Date.now() - started;
  await logAi({
    traceId: ctx.traceId,
    drawingId: ctx.drawingId,
    provider: 'bailian',
    model,
    task: 'embed',
    latencyMs,
    // 百炼 embedding 按 token 计费，单价随账号档位变化，这里不猜单价，只记 token
    request: { count: texts.length, model, dim },
    response: { dim, count: vectors.length, totalTokens },
  });

  return { vectors, model, latencyMs, dim };
}
