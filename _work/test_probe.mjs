import fs from 'node:fs';
const env = {};
for (const line of fs.readFileSync('web/.env.test.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const anon = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const svc = env.SUPABASE_SERVICE_ROLE_KEY;
console.log('url:', url);

for (const [label, key] of [['anon', anon], ['service_role', svc]]) {
  const res = await fetch(`${url}/rest/v1/`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  const body = await res.text();
  console.log(`\n[${label}] status=${res.status} body=${body.slice(0, 160)}`);
}
