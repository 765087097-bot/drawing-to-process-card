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

const buckets = [env.SUPABASE_BUCKET_DRAWINGS || 'drawings', env.SUPABASE_BUCKET_EXPORTS || 'exports'];

const list = await fetch(`${url}/storage/v1/bucket`, { headers: H }).then((r) => r.json());
const existing = new Set(list.map((b) => b.name));
console.log('现有桶：', [...existing].join(',') || '无');

for (const name of buckets) {
  if (existing.has(name)) { console.log(`桶 ${name} 已存在，跳过`); continue; }
  const res = await fetch(`${url}/storage/v1/bucket`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({ name, public: false, file_size_limit: 20971520, allowed_mime_types: null }),
  });
  const text = await res.text();
  console.log(`建桶 ${name}: ${res.status} ${text.slice(0, 160)}`);
}

const after = await fetch(`${url}/storage/v1/bucket`, { headers: H }).then((r) => r.json());
console.log('最终桶：', after.map((b) => `${b.name}(public=${b.public})`).join(', '));
