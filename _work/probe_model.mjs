// 只读探测：确认 DeepSeek 请求实际落到哪个模型、时延是否可信。
// 用法：node _work/probe_model.mjs
// 输出：配置的 base/model、API 返回的 model/id、3 次调用的耗时与 tokens、疑似不一致项。
import fs from 'node:fs';
import path from 'node:path';

const envPath = path.join(process.cwd(), 'web', '.env.local');
if (!fs.existsSync(envPath)) {
  console.error('缺少 web/.env.local');
  process.exit(1);
}

const env = {};
for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
  if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
}

const base = (env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
const model = env.DEEPSEEK_MODEL || 'deepseek-chat';
const key = env.DEEPSEEK_API_KEY;
if (!key) {
  console.error('未配置 DEEPSEEK_API_KEY');
  process.exit(1);
}

const host = (() => {
  try {
    return new URL(base).host;
  } catch {
    return base;
  }
})();

console.log('配置：');
console.log(`  base_url = ${base}`);
console.log(`  host     = ${host}`);
console.log(`  model    = ${model}`);
console.log(`  key      = ${key.slice(0, 6)}…${key.slice(-4)}（已脱敏）`);
console.log('');

async function listModels() {
  try {
    const res = await fetch(`${base}/models`, { headers: { Authorization: `Bearer ${key}` } });
    const text = await res.text();
    if (!res.ok) {
      console.log(`GET /models → HTTP ${res.status}：${text.slice(0, 200)}`);
      return;
    }
    const body = JSON.parse(text);
    const ids = (body.data ?? []).map((d) => d.id);
    console.log(`GET /models → 可用模型：${ids.length ? ids.join(', ') : '（空）'}`);
  } catch (e) {
    console.log(`GET /models 失败：${e.message}`);
  }
}

async function chatOnce(i) {
  const started = Date.now();
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: '只输出 JSON，不解释。' },
        { role: 'user', content: '返回 {"ok":true,"n":' + i + '}，不要其他内容。' },
      ],
      temperature: 0.2,
      max_tokens: 64,
      response_format: { type: 'json_object' },
      stream: false,
    }),
  });
  const latency = Date.now() - started;
  const text = await res.text();
  let body = {};
  try {
    body = JSON.parse(text);
  } catch {
    /* 非 JSON 保留原文 */
  }
  if (!res.ok) {
    console.log(`第 ${i} 次 → HTTP ${res.status}：${(body?.error?.message ?? text).slice(0, 200)}`);
    return null;
  }
  const usage = body.usage ?? {};
  const out = usage.completion_tokens ?? 0;
  const tps = latency > 0 ? ((out / latency) * 1000).toFixed(1) : '—';
  console.log(
    `第 ${i} 次 → 返回 model=${body.model ?? '—'}，id=${body.id ?? '—'}，` +
      `耗时 ${latency}ms，tokens ${usage.prompt_tokens ?? '?'}+${out}，${tps} tok/s`
  );
  return { latency, model: body.model, outTokens: out };
}

await listModels();
console.log('');

const runs = [];
for (let i = 1; i <= 3; i++) {
  const r = await chatOnce(i);
  if (r) runs.push(r);
}

console.log('');
const returned = [...new Set(runs.map((r) => r.model).filter(Boolean))];
if (returned.length === 0) {
  console.log('结论：没有成功的调用，无法判断模型路由。');
} else if (returned.some((m) => m !== model)) {
  console.log(`结论：请求 ${model}，实际返回 ${returned.join(' / ')} —— 请求被网关改派，需向网关/代理方确认。`);
} else {
  console.log(`结论：请求与实际返回一致（${returned.join(' / ')}）。`);
}
if (runs.length > 0) {
  const lat = runs.map((r) => r.latency).sort((a, b) => a - b);
  console.log(`时延样本：${lat.join(' / ')} ms（中位数 ${lat[Math.floor(lat.length / 2)]} ms）`);
}

// ---------- 长输出测试：验证“2000+ tokens 只用 200ms”是否可能 ----------
console.log('');
console.log('长输出测试（约 1000 tokens，测真实吞吐）：');
{
  const started = Date.now();
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: '只输出 JSON。' },
        {
          role: 'user',
          content:
            '生成一个 JSON：{"steps":[{"no":1,"name":"下料","content":"示例文字示例文字","basis":"依据"}]}，' +
            'steps 数组必须包含 40 个元素，每个 name/content/basis 都写满中文描述，不要省略。',
        },
      ],
      temperature: 0.2,
      max_tokens: 1600,
      response_format: { type: 'json_object' },
      stream: false,
    }),
  });
  const latency = Date.now() - started;
  const text = await res.text();
  let body = {};
  try {
    body = JSON.parse(text);
  } catch {
    /* 忽略 */
  }
  if (!res.ok) {
    console.log(`  失败：HTTP ${res.status}，${(body?.error?.message ?? text).slice(0, 200)}`);
  } else {
    const out = body.usage?.completion_tokens ?? 0;
    const tps = latency > 0 ? ((out / latency) * 1000).toFixed(1) : '—';
    const choice = body.choices?.[0] ?? {};
    const content = choice.message?.content ?? '';
    console.log(`  返回 model=${body.model ?? '—'}，耗时 ${latency}ms，completion ${out} tokens，${tps} tok/s`);
    console.log(
      `  finish_reason=${choice.finish_reason ?? '—'}，内容 ${content.length} 字符，前 120 字：${content
        .slice(0, 120)
        .replace(/\s+/g, ' ')}`
    );
    console.log(
      out > 300 && latency < 500
        ? '  注意：短耗时 + 长输出，与正常公网推理不符，需向网关确认是否命中缓存或转发异常。'
        : '  吞吐量级与常规在线推理相符。'
    );
  }
}

