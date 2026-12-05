import fs from 'node:fs';

const env = {};
for (const line of fs.readFileSync('web/.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}
const H = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` };
const id = process.argv[2];

const rows = await fetch(
  `${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/ai_logs?select=*&drawing_id=eq.${id}&task=eq.extract&limit=1`,
  { headers: H }
).then((r) => r.json());

const raw = JSON.stringify(rows[0]?.request ?? {});
const text = JSON.parse(raw).prompt ?? '';
const lines = text.split('\\n').join('\n').split('\n');
console.log('--- 含 RZ/RA/SCALE/A3 的行 ---');
for (const l of lines) if (/RZ\s?10|RA\s?\d|SCALE|ISO 2768|^\s*A3\b/i.test(l)) console.log(l.trim().slice(0, 160));
