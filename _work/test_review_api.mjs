import fs from 'node:fs';

const env = {};
for (const line of fs.readFileSync('web/.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}
const H = {
  apikey: env.SUPABASE_SERVICE_ROLE_KEY,
  Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
  'Content-Type': 'application/json',
};
const U = env.NEXT_PUBLIC_SUPABASE_URL;

const drawingId = '3f713b5a-bb9e-460c-a25d-2822a22b893a';
const fields = await fetch(
  `${U}/rest/v1/drawing_fields?select=id,field_key,field_value,review_status&drawing_id=eq.${drawingId}&field_key=in.(sheet_size,scale)`,
  { headers: H }
).then((r) => r.json());
console.log('before:', fields.map((f) => `${f.field_key}=${f.field_value}/${f.review_status}`).join('  '));

const paper = fields.find((f) => f.field_key === 'sheet_size');
const scale = fields.find((f) => f.field_key === 'scale');

const res = await fetch(`http://127.0.0.1:3000/api/drawings/${drawingId}/review`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    updates: [
      { id: paper.id, action: 'confirm', field_value: 'A2' },
      { id: scale.id, action: 'confirm' },
    ],
  }),
});
console.log('api:', res.status, await res.text());

const after = await fetch(
  `${U}/rest/v1/drawing_fields?select=field_key,field_value,corrected_value,review_status,reviewed_by,reviewed_at&drawing_id=eq.${drawingId}&field_key=in.(paper_size,scale)`,
  { headers: H }
).then((r) => r.json());
console.log('after:', JSON.stringify(after, null, 1));
