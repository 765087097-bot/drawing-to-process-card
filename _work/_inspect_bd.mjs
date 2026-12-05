import fs from 'node:fs';

const env = {};
for (const line of fs.readFileSync('web/.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}
const { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = env;
const H = { apikey: key, Authorization: `Bearer ${key}` };
const get = (p) => fetch(`${url}/rest/v1/${p}`, { headers: H }).then((r) => r.json());

const id = '3f713b5a-bb9e-460c-a25d-2822a22b893a';
const [d] = await get(`drawings?select=id,drawing_no,status,parse_finished_at&id=eq.${id}`);
console.log('drawing:', JSON.stringify(d));

const fields = await get(
  `drawing_fields?select=field_key,field_value,raw_text,confidence,review_status,unit,value_num,tol_upper,tol_lower&drawing_id=eq.${id}&order=seq`
);
const dims = fields.filter((f) => f.field_key === 'dimension');
console.log('\nfields total', fields.length, '| dims', dims.length);
for (const f of fields.filter((x) => x.field_key !== 'dimension')) {
  console.log(`  ${f.field_key}: ${JSON.stringify(f.field_value)} | conf=${f.confidence} | ${f.review_status}`);
}
console.log('  dims:', dims.map((x) => `${x.value_num}${x.tol_upper ?? ''}/${x.tol_lower ?? ''}`).join(' '));

const cards = await get(
  `process_cards?select=id,card_no,card_version,status,created_at,blocked_count,warn_count,model_used&drawing_id=eq.${id}&order=created_at`
);
console.log('\ncards:');
for (const c of cards) console.log(' ', JSON.stringify(c));

for (const c of cards) {
  const steps = await get(`process_steps?select=seq,step_name,equipment,basis_type,basis,needs_confirm&card_id=eq.${c.id}&order=seq`);
  console.log(`\nsteps of ${c.card_no} (${steps.length}):`);
  for (const s of steps) console.log(`  ${s.seq} ${s.step_name} | ${s.equipment ?? '-'} | ${s.basis_type} | confirm=${s.needs_confirm}`);
  const rcs = await get(`process_cards?select=rule_check&id=eq.${c.id}`);
  const items = rcs[0]?.rule_check?.items ?? [];
  const by = {};
  for (const i of items) by[i.status] = (by[i.status] ?? 0) + 1;
  console.log('  rule_check:', JSON.stringify(by));
  for (const i of items.filter((x) => x.status === 'BLOCK' || x.status === 'WARN')) {
    console.log(`   - ${i.ruleCode} ${i.status} ${i.name}: ${i.detail}`);
  }
}

// GT 关键行
const gt = fs.readFileSync('_work/gt/BD-001558-B2.csv', 'utf8').trim().split(/\r?\n/);
const head = gt[0].split(',');
const idx = (k) => head.indexOf(k);
console.log('\nGT key fields:');
for (const line of gt.slice(1)) {
  const cols = line.match(/("(?:[^"]|"")*"|[^,]*)/g)?.filter((_, i) => i % 2 === 0) ?? [];
  const key = cols[idx('field_key')];
  if (key && key !== 'dimension') console.log(`  ${key}: ${cols[idx('field_value')]} (presence=${cols[idx('presence')]})`);
}
console.log('GT rows:', gt.length - 1);
