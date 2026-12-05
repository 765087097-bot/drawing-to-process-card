import { need, opt, num } from '@/lib/env';
import type { OcrPage } from '@/lib/ai/fields';

/**
 * 调用本地 OCR 微服务（services/ocr，FastAPI + RapidOCR/PP-OCRv4）。
 * 单独成文件的原因：OCR 是"可替换部件"——将来换成云 OCR 或 PaddleOCR 服务，
 * 只改这里，parse 路由不动。
 */

export interface OcrServiceResult {
  engine: string;
  pageCount: number;
  truncated: boolean;
  pages: OcrPage[];
  elapsedMs: number;
}

export class OcrError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OcrError';
  }
}

export async function callOcrService(
  buf: Buffer,
  fileName: string,
  mimeType: string
): Promise<OcrServiceResult> {
  const base = opt('OCR_SERVICE_URL', 'http://127.0.0.1:8001').replace(/\/+$/, '');
  const timeoutMs = num('OCR_TIMEOUT_MS', 180000);
  const maxPages = Math.round(num('OCR_MAX_PAGES', 5));

  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(buf)], { type: mimeType }), fileName);
  form.append('max_pages', String(maxPages));

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${base}/ocr`, {
      method: 'POST',
      headers: { 'X-OCR-Token': need('OCR_SERVICE_TOKEN') },
      body: form,
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    const err = e as Error;
    if (err.name === 'AbortError') {
      throw new OcrError(`OCR 服务超时（${timeoutMs} ms）`);
    }
    throw new OcrError(
      `连不上 OCR 服务 ${base}。请先在另一个终端执行：cd services/ocr && python -m uvicorn main:app --host 127.0.0.1 --port 8001`
    );
  }
  clearTimeout(timer);

  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 300);
    try {
      msg = JSON.parse(text)?.detail ?? msg;
    } catch {
      /* 保持原文 */
    }
    throw new OcrError(`OCR 服务 HTTP ${res.status}：${msg}`);
  }

  let body: {
    ok?: boolean;
    engine?: string;
    page_count?: number;
    truncated?: boolean;
    elapsed_ms?: number;
    pages?: OcrPage[];
  };
  try {
    body = JSON.parse(text);
  } catch {
    throw new OcrError('OCR 服务返回的不是 JSON');
  }
  if (!body.pages?.length) {
    throw new OcrError('OCR 没有识别出任何页面');
  }

  return {
    engine: body.engine ?? 'unknown',
    pageCount: body.page_count ?? body.pages.length,
    truncated: Boolean(body.truncated),
    pages: body.pages,
    elapsedMs: body.elapsed_ms ?? 0,
  };
}
