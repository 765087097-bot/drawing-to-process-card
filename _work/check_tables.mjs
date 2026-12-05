import fs from 'node:fs';
const env = {};
for (const line of fs.readFileSync('web/.env.test.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
const H = { apikey: key, Authorization: `Bearer ${key}` };
const tables = ['drawings','drawing_fields','process_rules','process_cards','process_steps','card_signoffs','ai_logs','step_edits'];
for (const t of tables) {
  const res = await fetch(`${url}/rest/v1/${t}?select=*&limit=1`, { headers: H });
  const body = await res.text();
  console.log(`${t}: ${res.status} ${body}`);
}
