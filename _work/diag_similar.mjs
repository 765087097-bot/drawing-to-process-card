/**
 * 诊断：为什么 3 张样图的向量检索命中 0 张历史卡。
 * 只读，不写库。
 *
 * 输出：
 *  1. 每张历史卡是否有 embedding（null 说明种子导入时 embedding 调用失败）
 *  2. 样图摘要（与 generate.ts buildDrawingSummary 完全同口径）
 *  3. 样图与每张历史卡的 cosine 相似度（本地计算，绕过阈值）
 *  4. match_similar_cards 在 0.75 / 0.65 / 0.55 下的命中数
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const env = {};
for (const line of fs.readFileSync(path.join(root, 'web/.env.local'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
const H = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };

async function rest(pathname, init = {}) {
  const res = await fetch(`${url}/rest/v1/${pathname}`, { ...init, headers: { ...H, ...(init.headers ?? {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${pathname} → ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

function parseVec(v) {
  if (!v) return null;
  if (Array.isArray(v)) return v.map(Number);
  const s = String(v).trim().replace(/^\[/, '').replace(/\]$/, '');
  if (!s) return null;
  return s.split(',').map(Number);
}

function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

async function embed(text) {
  const base = (env.EMBEDDING_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/+$/, '');
  const model = env.EMBEDDING_MODEL || 'text-embedding-v3';
  const dim = Number(env.EMBEDDING_DIM || 1024);
  const res = await fetch(`${base}/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.EMBEDDING_API_KEY}` },
    body: JSON.stringify({ model, input: [text], dimensions: dim, encoding_format: 'float' }),
  });
  const bodyText = await res.text();
  if (!res.ok) throw new Error(`embedding HTTP ${res.status}: ${bodyText.slice(0, 300)}`);
  return JSON.parse(bodyText).data[0].embedding;
}

const fmtTol = (d) => {
  const base = `${d.nominal}${d.unit ? ` ${d.unit}` : ''}`;
  if (d.tolUpper === null && d.tolLower === null) return base;
  const up = d.tolUpper === null ? '?' : d.tolUpper > 0 ? `+${d.tolUpper}` : String(d.tolUpper);
  const low = d.tolLower === null ? '?' : String(d.tolLower);
  return `${base}（${up}/${low}）`;
};

const drawings = await rest(
  'drawings?select=id,drawing_no,part_name,uploaded_by,status,created_at&order=created_at'
);
console.log('图纸清单：');
for (const d of drawings) {
  console.log(`  ${d.uploaded_by === 'seed-history' ? '[历史]' : '[样图]'} ${d.drawing_no}｜${d.part_name}｜${d.status}`);
}

const seedDrawings = drawings.filter((d) => d.uploaded_by === 'seed-history');
const sampleDrawings = drawings.filter((d) => d.uploaded_by !== 'seed-history');
if (seedDrawings.length === 0) throw new Error('没有 seed-history 历史图纸');
if (sampleDrawings.length === 0) throw new Error('没有样图');

const seedCards = await rest(
  `process_cards?drawing_id=in.(${seedDrawings.map((d) => d.id).join(',')})&select=id,card_no,status,drawing_id,embedding`
);
console.log('\n历史卡 embedding 状态：');
for (const c of seedCards) {
  const v = parseVec(c.embedding);
  console.log(`  ${c.card_no}｜${c.status}｜embedding ${v ? `有（${v.length} 维）` : '缺失（null）'}`);
}

const seedVectors = seedCards
  .map((c) => ({ card: c, vec: parseVec(c.embedding) }))
  .filter((x) => x.vec);

for (const d of sampleDrawings) {
  const fields = await rest(
    `drawing_fields?drawing_id=eq.${d.id}&select=field_key,field_label,field_value,corrected_value,value_type,value_num,tol_upper,tol_lower,unit,review_status,seq&order=seq`
  );
  // 诊断用：不按 review_status 过滤，尽量还原“生成当时”的摘要（样图之后被 --revert-only 还原为 pending）
  const confirmed = fields.filter((f) => f.review_status !== 'rejected');
  const pick = (k) => {
    const f = confirmed.find((x) => x.field_key === k);
    return (f?.corrected_value ?? f?.field_value ?? '').trim();
  };
  const dims = confirmed
    .filter((f) => f.field_key === 'dimension' && f.value_num !== null)
    .map((f) => ({
      nominal: Number(f.value_num),
      tolUpper: f.tol_upper === null ? null : Number(f.tol_upper),
      tolLower: f.tol_lower === null ? null : Number(f.tol_lower),
      unit: f.unit,
    }));
  const partName =
    d.part_name ?? (fields.find((f) => f.field_key === 'part_name')?.corrected_value ?? null) ?? (fields.find((f) => f.field_key === 'part_name')?.field_value ?? null);
  const summary = [
    partName ?? '',
    pick('material'),
    pick('thread'),
    pick('heat_treatment'),
    pick('surface_treatment'),
    pick('surface_roughness'),
    dims.length > 0 ? `主要尺寸 ${dims.slice(0, 6).map(fmtTol).join('、')}` : '',
  ]
    .filter(Boolean)
    .join('；');

  console.log(`\n=== 样图 ${d.drawing_no}｜${d.part_name} ===`);
  const statusCount = {};
  for (const f of fields) statusCount[f.review_status] = (statusCount[f.review_status] ?? 0) + 1;
  console.log(`  字段核对状态：${JSON.stringify(statusCount)}`);
  console.log(`  字段键：${fields.map((f) => f.field_key).filter((k, i, a) => a.indexOf(k) === i).join('、')}`);
  console.log(
    `  part_name 字段值：${JSON.stringify(
      fields.filter((f) => f.field_key === 'part_name').map((f) => f.corrected_value ?? f.field_value)
    )}`
  );
  console.log(`摘要：${summary}`);

  let q;
  try {
    q = await embed(summary);
  } catch (e) {
    console.log(`  embedding 失败：${e.message}`);
    continue;
  }

  console.log('  与历史卡 cosine：');
  for (const { card, vec } of seedVectors) {
    console.log(`    ${card.card_no}：${cosine(q, vec).toFixed(4)}`);
  }

  for (const th of [0.75, 0.65, 0.55, 0.45]) {
    const raw = await rest('rpc/match_similar_cards', {
      method: 'POST',
      body: JSON.stringify({
        query_embedding: q,
        exclude_drawing: d.id,
        match_count: 3,
        min_similarity: th,
      }),
    });
    const data = Array.isArray(raw) ? raw : null;
    if (!data) {
      console.log(`  阈值 ${th}：RPC 返回非数组 → ${JSON.stringify(raw).slice(0, 200)}`);
      continue;
    }
    console.log(`  阈值 ${th}：命中 ${data.length} 张${data.length ? ' → ' + data.map((r) => `${r.card_no}(${Number(r.similarity).toFixed(3)})`).join('、') : ''}`);
  }
}
