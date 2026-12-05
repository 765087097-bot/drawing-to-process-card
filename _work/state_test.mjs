import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
function loadEnv(f) {
  const e = {}; const p = path.join(root, f);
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
const H = { apikey: key, Authorization: `Bearer ${key}` };
const get = async (p) => (await fetch(`${url}/rest/v1/${p}`, { headers: H })).json();

for (const t of ['drawings','drawing_fields','process_rules','process_cards','process_steps','card_signoffs','ai_logs','step_edits']) {
  const r = await get(`${t}?select=*&limit=1`);
  const cnt = Array.isArray(r) ? `rows(head)=${r.length}` : JSON.stringify(r).slice(0, 80);
  console.log(`${t}: ${cnt}`);
}
const cards = await get('process_cards?select=card_no,status,generated_by_ai,embedding');
console.log('\ncards:');
for (const c of cards) console.log(' ', c.card_no, c.status, 'ai=' + c.generated_by_ai, 'emb=' + (c.embedding ? '1024' : 'null'));
const ov = await get('v_drawing_overview?select=drawing_no,part_name,status,field_count,card_status');
console.log('\nv_drawing_overview:');
for (const o of ov) console.log(' ', o.drawing_no, o.part_name, o.status, 'fields=' + o.field_count, 'card=' + o.card_status);
