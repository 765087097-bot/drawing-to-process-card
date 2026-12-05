import fs from 'node:fs';

const env = {};
for (const line of fs.readFileSync('web/.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}

async function probe(name, url, headers) {
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(25000) });
    const text = (await r.text()).slice(0, 200);
    console.log(`${name}: HTTP ${r.status} ${r.ok ? 'OK' : 'FAIL'} ${text.replace(/\n/g, ' ')}`);
  } catch (e) {
    console.log(`${name}: ERROR ${e.name} ${String(e.message).slice(0, 160)}`);
  }
}

console.log('URL =', env.NEXT_PUBLIC_SUPABASE_URL);
await probe(
  'supabase/rest',
  `${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/drawings?select=id,file_name,status&limit=1`,
  { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` }
);
await probe('supabase/storage', `${env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/bucket`, {
  apikey: env.SUPABASE_SERVICE_ROLE_KEY,
  Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
});
await probe('deepseek/models', `${env.DEEPSEEK_BASE_URL}/models`, {
  Authorization: `Bearer ${env.DEEPSEEK_API_KEY}`,
});
