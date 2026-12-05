import fs from 'node:fs';

const env = {};
for (const line of fs.readFileSync('web/.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}
const { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = env;
const H = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
const get = (p) => fetch(`${url}/rest/v1/${p}`, { headers: H }).then((r) => r.json());

const ds = await get('drawings?select=id,drawing_no,part_name,status,file_name,page_count,avg_confidence&order=uploaded_at');
console.log('drawings:', ds.length);
for (const d of ds) console.log(' ', d.id, '|', d.drawing_no, '|', d.part_name, '|', d.status, '|', d.file_name);

const cards = await get('process_cards?select=id,card_no,card_version,status,drawing_id');
console.log('process_cards:', cards.length, JSON.stringify(cards).slice(0, 800));

const steps = await get('process_steps?select=id&limit=1');
console.log('process_steps sample:', JSON.stringify(steps));

const rules = await get('process_rules?select=rule_code&limit=3');
console.log('process_rules:', JSON.stringify(rules));

const fc = await get('drawing_fields?select=drawing_id,review_status');
const by = {};
for (const f of fc) by[f.drawing_id] = by[f.drawing_id] ?? { total: 0, pending: 0, confirmed: 0, corrected: 0, rejected: 0 };
for (const f of fc) {
  by[f.drawing_id].total++;
  by[f.drawing_id][f.review_status] = (by[f.drawing_id][f.review_status] ?? 0) + 1;
}
console.log('fields by drawing:', JSON.stringify(by, null, 1));
