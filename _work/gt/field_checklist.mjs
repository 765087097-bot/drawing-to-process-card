import fs from 'node:fs';
import path from 'node:path';

const env = {};
for (const line of fs.readFileSync('web/.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}
const { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = env;
const H = { apikey: key, Authorization: `Bearer ${key}` };
const get = (p) => fetch(`${url}/rest/v1/${p}`, { headers: H }).then((r) => r.json());

const drawings = await get(
  'drawings?select=id,drawing_no,file_name,status,page_count,avg_confidence&status=eq.parsed&order=created_at'
);

const gtFiles = {
  'BD-001558/B2': '_work/gt/BD-001558-B2.csv',
  'RJ-M36 Insert': '_work/gt/RJ-M36-Insert.csv',
  'RJ-M36 Insert-2': '_work/gt/RJ-M36-Insert-2.csv',
};

function parseCsv(file) {
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const lines = text.trim().split(/\r?\n/);
  const head = lines[0].split(',');
  const rows = [];
  for (const line of lines.slice(1)) {
    // 简单 CSV：字段里没有未转义逗号（GT 模板如此）
    const cells = [];
    let cur = '';
    let q = false;
    for (const ch of line) {
      if (ch === '"') q = !q;
      else if (ch === ',' && !q) {
        cells.push(cur);
        cur = '';
      } else cur += ch;
    }
    cells.push(cur);
    const o = {};
    head.forEach((h, i) => (o[h.trim()] = (cells[i] ?? '').replace(/^"|"$/g, '').trim()));
    rows.push(o);
  }
  return rows;
}

for (const d of drawings) {
  const fields = await get(
    `drawing_fields?select=seq,field_key,field_label,field_value,corrected_value,raw_text,confidence,review_status,is_key_field,value_num,tol_upper,tol_lower,unit,page_no&drawing_id=eq.${d.id}&order=seq`
  );
  const gt = gtFiles[d.drawing_no] ? parseCsv(gtFiles[d.drawing_no]) : null;
  const gtMap = {};
  for (const r of gt ?? []) if (r.field_key !== 'dimension') gtMap[r.field_key] = r;

  console.log(`\n=== ${d.drawing_no} | ${d.file_name} | ${d.status} | fields=${fields.length} | pages=${d.page_count}`);
  for (const f of fields.filter((x) => x.field_key !== 'dimension')) {
    const g = gtMap[f.field_key];
    console.log(
      `  ${f.field_key}\t${JSON.stringify(f.field_value)}\tconf=${f.confidence}\t${f.review_status}\tkey=${f.is_key_field}\tGT=${g ? JSON.stringify(g.truth_value) : '-'}`
    );
  }
  const dims = fields.filter((x) => x.field_key === 'dimension');
  console.log(`  dims=${dims.length} GTdim=${(gt ?? []).filter((r) => r.field_key === 'dimension').length}`);
  console.log(
    '  ' + dims.map((x) => `${x.value_num}(${x.tol_upper ?? ''}/${x.tol_lower ?? ''})${x.unit ?? ''}`).join(' ')
  );
  if (gt) {
    console.log(
      '  GT ' + gt.filter((r) => r.field_key === 'dimension').map((r) => `${r.truth_num}(${r.tol_upper}/${r.tol_lower})`).join(' ')
    );
  }
}
