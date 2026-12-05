import fs from 'node:fs';
const env = {};
for (const line of fs.readFileSync('web/.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}
const { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = env;
const H = { apikey: key, Authorization: `Bearer ${key}` };
const rows = await fetch(
  `${url}/rest/v1/drawing_fields?select=drawing_id,field_key,field_value,value_num,tol_upper,tol_lower,unit,confidence,review_status,seq&order=drawing_id,seq`,
  { headers: H }
).then((r) => r.json());
const by = {};
for (const r of rows) (by[r.drawing_id] ??= []).push(r);
for (const [id, fs2] of Object.entries(by)) {
  console.log('\n==', id);
  for (const f of fs2) console.log(` ${f.field_key} = ${f.field_value} | ${f.value_num ?? ''} ${f.tol_upper ?? ''}/${f.tol_lower ?? ''} ${f.unit ?? ''} | conf ${f.confidence}`);
}
