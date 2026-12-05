import fs from 'node:fs';

const env = {};
for (const line of fs.readFileSync('web/.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}
const H = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` };
const U = env.NEXT_PUBLIC_SUPABASE_URL;

const drawings = await fetch(
  `${U}/rest/v1/drawings?select=id,file_name,status,drawing_no,avg_confidence,page_count,error_message&order=uploaded_at`,
  { headers: H }
).then((r) => r.json());

for (const d of drawings) {
  console.log(`\n=== ${d.file_name} | ${d.status} | 图号=${d.drawing_no ?? '-'} | 平均置信度=${d.avg_confidence ?? '-'} | 页=${d.page_count}`);
  if (d.error_message) console.log('错误：', d.error_message);
  const f = await fetch(
    `${U}/rest/v1/drawing_fields?select=field_key,field_label,field_value,value_num,tol_upper,tol_lower,unit,confidence,route,is_key_field,review_note&drawing_id=eq.${d.id}&order=seq`,
    { headers: H }
  ).then((r) => r.json());
  const dims = f.filter((x) => x.field_key === 'dimension');
  const others = f.filter((x) => x.field_key !== 'dimension');
  for (const x of others) {
    console.log(
      `${x.route === 'auto' ? 'A' : x.route === 'yellow' ? 'Y' : 'M'} ${x.field_label}: ${x.field_value ?? '(空)'}` +
        ` conf=${x.confidence ?? '-'}${x.is_key_field ? ' [K1]' : ''}${x.review_note ? ' ⚠ ' + x.review_note : ''}`
    );
  }
  console.log(`尺寸 ${dims.length} 条：`);
  for (const x of dims) {
    const tol = [x.tol_upper, x.tol_lower].filter((v) => v !== null).join('/');
    console.log(
      `  ${x.route === 'auto' ? 'A' : x.route === 'yellow' ? 'Y' : 'M'} ${x.field_value}  nominal=${x.value_num} tol=${tol || '-'} unit=${x.unit ?? '-'} conf=${x.confidence ?? '-'}`
    );
  }
}
