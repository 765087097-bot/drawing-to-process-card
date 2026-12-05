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
  Prefer: 'return=representation',
};
const U = env.NEXT_PUBLIC_SUPABASE_URL;
const id = '3f713b5a-bb9e-460c-a25d-2822a22b893a';

// 把刚才 API 测试留下的痕迹还原，保持样例数据为"全部待确认"
await fetch(`${U}/rest/v1/drawing_fields?drawing_id=eq.${id}&field_key=eq.sheet_size`, {
  method: 'PATCH',
  headers: H,
  body: JSON.stringify({
    field_value: 'A1',
    corrected_value: null,
    review_status: 'pending',
    reviewed_by: null,
    reviewed_at: null,
  }),
});
await fetch(`${U}/rest/v1/drawing_fields?drawing_id=eq.${id}&field_key=eq.scale`, {
  method: 'PATCH',
  headers: H,
  body: JSON.stringify({ review_status: 'pending', reviewed_by: null, reviewed_at: null }),
});
await fetch(`${U}/rest/v1/drawings?id=eq.${id}`, {
  method: 'PATCH',
  headers: H,
  body: JSON.stringify({ status: 'parsed' }),
});

const check = await fetch(
  `${U}/rest/v1/drawing_fields?select=field_key,field_value,review_status&drawing_id=eq.${id}&field_key=in.(sheet_size,scale)`,
  { headers: H }
).then((r) => r.json());
console.log(check);
