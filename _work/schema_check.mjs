import fs from 'node:fs';

const env = {};
for (const line of fs.readFileSync('web/.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}
const H = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` };
const q = async (name, path) => {
  const r = await fetch(env.NEXT_PUBLIC_SUPABASE_URL + path, { headers: H });
  console.log(name, r.status, (await r.text()).slice(0, 200));
};
await q('card_signoffs', '/rest/v1/card_signoffs?select=id&limit=1');
await q('drawing_fields 公差列', '/rest/v1/drawing_fields?select=value_num,tol_upper,tol_lower,unit,route&limit=1');
await q('process_cards 版本列', '/rest/v1/process_cards?select=supersedes_card_id,change_reason&limit=1');
