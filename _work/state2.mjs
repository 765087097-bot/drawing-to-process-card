import fs from 'node:fs';
const env = {};
for (const line of fs.readFileSync('web/.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}
const { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = env;
const H = { apikey: key, Authorization: `Bearer ${key}` };
const get = (p) => fetch(`${url}/rest/v1/${p}`, { headers: H }).then((r) => r.json());

const logs = await get('ai_logs?select=provider,task,status');
console.log('ai_logs total:', logs.length);
const by = {};
for (const l of logs) { const k = `${l.provider}/${l.task}/${l.status}`; by[k] = (by[k] ?? 0) + 1; }
console.log('ai_logs by provider/task/status:', JSON.stringify(by, null, 1));

const cards = await get('process_cards?select=id,card_no,status,drawing_id,generated_by_ai,created_at');
console.log('\ncards total:', cards.length);
for (const c of cards) console.log(' ', c.card_no, '|', c.status, '| ai=' + c.generated_by_ai, '|', c.drawing_id);

const steps = await get('process_steps?select=card_id');
const sc = {};
for (const s of steps) sc[s.card_id] = (sc[s.card_id] ?? 0) + 1;
console.log('\nsteps per card:', JSON.stringify(sc, null, 1));

const signoffs = await get('card_signoffs?select=card_id,role,action,actor');
console.log('signoffs total:', signoffs.length);

const rules = await get('process_rules?select=rule_code');
console.log('process_rules count:', rules.length, rules.map(r => r.rule_code).join(','));
