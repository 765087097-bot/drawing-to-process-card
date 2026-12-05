/**
 * 测试库版：把 rules.json 的 18 条规则写入测试库 process_rules。
 * env 优先读 .env.test.local，缺失项回退 .env.local（仅复用只读的 embedding/模型配置）。
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
function loadEnv(f) {
  const e = {};
  const p = path.join(root, f);
  if (!fs.existsSync(p)) return e;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !line.trim().startsWith('#')) e[m[1]] = m[2].trim();
  }
  return e;
}
const env = { ...loadEnv('web/.env.local'), ...loadEnv('web/.env.test.local') };
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
const H = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };

async function rest(pathname, init = {}) {
  const res = await fetch(`${url}/rest/v1/${pathname}`, {
    ...init,
    headers: { ...H, ...(init.headers ?? {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${pathname} → ${res.status} ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : null;
}

const rules = JSON.parse(
  fs.readFileSync(path.join(root, 'web/lib/process/rules.json'), 'utf8')
);

const rows = rules.map((r) => ({
  rule_code: r.code,
  name: r.name,
  category: r.category,
  condition: r.condition,
  assertion: r.assertion,
  severity: r.severity,
  message: r.message,
  hint: r.hint,
  source: r.source,
  is_active: true,
  rule_version: '1.0',
}));

await rest('process_rules?on_conflict=rule_code', {
  method: 'POST',
  headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
  body: JSON.stringify(rows),
});

const stored = await rest('process_rules?select=rule_code,name,category,severity,is_active,rule_version&order=rule_code');
console.log(`目标库：${url}`);
console.log(`rules.json 条数：${rules.length}`);
console.log(`process_rules 实际条数：${stored.length}`);
const inactive = stored.filter((r) => !r.is_active);
const bySeverity = stored.reduce((acc, r) => ((acc[r.severity] = (acc[r.severity] ?? 0) + 1), acc), {});
const byCategory = stored.reduce((acc, r) => ((acc[r.category] = (acc[r.category] ?? 0) + 1), acc), {});
console.log('按严重级别：', bySeverity);
console.log('按分类：', byCategory);
console.log('停用规则：', inactive.length);
const codes = new Set(stored.map((r) => r.rule_code));
const missing = rules.map((r) => r.code).filter((c) => !codes.has(c));
console.log('缺失编号：', missing.length ? missing.join(',') : '无');
