// 连通性测试：百炼 text-embedding-v3 是否可用（只发 1 条短文本，最小成本）
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const env = Object.fromEntries(
  fs.readFileSync(path.join(root, 'web/.env.local'), 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.includes('=') && !l.trim().startsWith('#'))
    .map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    })
);

const base = (env.EMBEDDING_BASE_URL || '').replace(/\/+$/, '');
const key = env.EMBEDDING_API_KEY || '';
const model = env.EMBEDDING_MODEL || 'text-embedding-v3';
console.log('base =', base, '| model =', model, '| key =', key ? key.slice(0, 6) + '***' + key.slice(-4) : '(空)');

const started = Date.now();
const res = await fetch(`${base}/embeddings`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
  body: JSON.stringify({
    model,
    input: ['法兰盘 45钢 精车外圆 φ150 h7 Ra1.6 调质'],
    dimensions: Number(env.EMBEDDING_DIM || 1024),
    encoding_format: 'float',
  }),
});
const text = await res.text();
console.log('HTTP', res.status, '|', Date.now() - started, 'ms');
try {
  const j = JSON.parse(text);
  if (res.ok) {
    const v = j.data?.[0]?.embedding;
    console.log('维度 =', v?.length, '| 前3值 =', v?.slice(0, 3));
    console.log('usage =', JSON.stringify(j.usage));
  } else {
    console.log('错误 =', JSON.stringify(j.error ?? j));
  }
} catch {
  console.log(text.slice(0, 500));
}
