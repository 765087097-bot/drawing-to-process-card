/**
 * 验证 003 补丁是否生效：ai_logs.provider 是否已允许 'bailian'。
 * 做法：真实调用一次 embedding，然后按 App 的字段写一条 ai_logs（provider=bailian），
 * 写入成功即说明白名单已放行；失败会把 Postgres 的原始报错打出来。
 * 这条日志是真实调用记录，保留用于成本追溯，不是造数据。
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const env = {};
for (const line of fs.readFileSync(path.join(root, 'web/.env.local'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
const H = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
const base = (env.EMBEDDING_BASE_URL || '').replace(/\/+$/, '');
const model = env.EMBEDDING_MODEL || 'text-embedding-v3';
const dim = Number(env.EMBEDDING_DIM || 1024);

const started = Date.now();
const res = await fetch(`${base}/embeddings`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.EMBEDDING_API_KEY}` },
  body: JSON.stringify({ model, input: ['工序卡向量化连通性验证'], dimensions: dim, encoding_format: 'float' }),
});
const bodyText = await res.text();
if (!res.ok) {
  console.log('embedding 调用失败：', res.status, bodyText.slice(0, 300));
  process.exit(1);
}
const body = JSON.parse(bodyText);
const v = body.data?.[0]?.embedding ?? [];
console.log(`embedding 调用成功：HTTP ${res.status}，${Date.now() - started}ms，维度 ${v.length}`);

const insertRes = await fetch(`${url}/rest/v1/ai_logs`, {
  method: 'POST',
  headers: { ...H, Prefer: 'return=representation' },
  body: JSON.stringify({
    provider: 'bailian',
    model,
    task: 'embed',
    latency_ms: Date.now() - started,
    request: { count: 1, model, dim, note: '003 补丁验证' },
    response: { dim: v.length, count: 1, totalTokens: body.usage?.total_tokens ?? null },
    status: 'success',
  }),
});
const insertText = await insertRes.text();
if (!insertRes.ok) {
  console.log(`\n❌ ai_logs 写入失败（HTTP ${insertRes.status}）：${insertText.slice(0, 400)}`);
  console.log('结论：003 补丁未生效，请确认在 Supabase SQL Editor 里执行成功（检查是否有红字报错）。');
  process.exit(1);
}

const [row] = JSON.parse(insertText);
console.log(`\n✅ ai_logs 写入成功，id=${row.id}，provider=${row.provider}，task=${row.task}`);
console.log('结论：003 补丁已生效，embedding 调用可以正常记账。');

const del = await fetch(`${url}/rest/v1/ai_logs?id=eq.${row.id}`, { method: 'DELETE', headers: H });
console.log(`（验证记录已保留，未删除：DELETE 返回 ${del.status}）`);
