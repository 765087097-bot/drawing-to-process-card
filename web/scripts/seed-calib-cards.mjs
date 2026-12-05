/**
 * 灌"校准用"工序卡：从法兰盘合成数据集的真值表批量建 图纸 → 字段 → 定稿卡。
 *
 * 为什么不用走 OCR + 大模型生成：阈值校准要的是**卡摘要的向量分布**，
 * 而摘要（buildDrawingSummary）只吃图纸字段（零件名/材料/热处理/表面处理/粗糙度/主要尺寸），
 * 不吃工序文本。真值表里的字段就是这批图的正确值，直接落库既省 30 次大模型调用，
 * 又避免模型幻觉污染向量分布——校准的样本必须干净，否则测出来的阈值是在测幻觉。
 *
 * 用法：
 *   node scripts/seed-calib-cards.mjs            # 默认 30 张（FLG-001…FLG-030）
 *   node scripts/seed-calib-cards.mjs --count 60
 *   node scripts/seed-calib-cards.mjs --dry-run
 *
 * 生成出来的卡：status=locked（已批准定稿）、created_by=calibration-seed、generated_by_ai=false，
 * 便于日后一眼区分"真跑出来的卡"和"灌进去校准的卡"。
 * 灌完还要跑一次 POST /api/admin/backfill-embeddings 才算真正入池。
 */

import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const count = (() => {
  const i = args.indexOf('--count');
  const v = i > -1 ? Number(args[i + 1]) : 30;
  return Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), 100) : 30;
})();

/**
 * 环境文件解析顺序与 `next dev` 一致：.env.development.local > .env.local > .env。
 * 生产库必须显式加 --allow-prod 才允许写——校准样本本来就该灌在开发库，
 * 之前因为脚本读 .env.local（生产）而页面读 .env.development.local（开发），
 * 出现过"灌完页面看不到、还污染生产库"的事故。
 */
const ENV_ORDER = process.env.DOTENV_FILE ? [process.env.DOTENV_FILE] : ['.env.development.local', '.env.local', '.env'];
const PROD_REF = 'ijxuflvmgwcggtpdzpaj';

function loadEnv(file) {
  try {
    const txt = readFileSync(path.join(root, file), 'utf8');
    for (const line of txt.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (!process.env[m[1]]) process.env[m[1]] = v;
    }
  } catch {
    /* ignore */
  }
}
for (const f of ENV_ORDER) loadEnv(f);

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('缺少 NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
  process.exit(1);
}
if (url.includes(PROD_REF) && !args.includes('--allow-prod')) {
  console.error(
    `拒绝执行：目标库是生产库（${url}）。校准样本请灌开发库；确需写生产库请加 --allow-prod。`
  );
  process.exit(1);
}
console.log(`目标库：${url}（读取顺序 ${ENV_ORDER.join(' > ')}）`);
const H = { apikey: key, Authorization: `Bearer ${key}`, 'User-Agent': 'curl/8.5.0', 'Content-Type': 'application/json' };

const csvPath = path.resolve(
  root,
  '..',
  'AI原生人才计划',
  '法兰盘合成数据集-v1',
  '真值_法兰盘100张.csv'
);
if (!existsSync(csvPath)) {
  console.error(`找不到真值表：${csvPath}`);
  process.exit(1);
}

/** 极简 CSV 解析：支持双引号包裹与 "" 转义（真值表就是这么导出的） */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQ = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') inQ = false;
      else cell += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else if (ch !== '\r') cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    if (row.some((c) => c.trim() !== '')) rows.push(row);
  }
  const head = rows.shift().map((h) => h.trim());
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

const gtRows = parseCsv(readFileSync(csvPath, 'utf8').replace(/^\uFEFF/, ''));
const drawingNos = [...new Set(gtRows.map((r) => r.drawing_no))].slice(0, count);
console.log(`真值表 ${gtRows.length} 行，图纸 ${new Set(gtRows.map((r) => r.drawing_no)).size} 张，本次取 ${drawingNos.length} 张`);

const numOrNull = (v) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));

async function rest(pathAndQuery, init = {}) {
  const res = await fetch(`${url}/rest/v1/${pathAndQuery}`, { headers: H, ...init });
  const text = await res.text();
  if (!res.ok) throw new Error(`${pathAndQuery} -> ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

// 现有编号，找最大登记顺序号（标准格式按特征号全局连续）
const existing = await rest('process_cards?select=card_no&card_no=like.2340-*&limit=1000');
let maxSeq = 0;
for (const c of existing) {
  const n = Number(String(c.card_no).slice('2340-'.length));
  if (Number.isFinite(n)) maxSeq = Math.max(maxSeq, n);
}
console.log(`现有 2340- 编号 ${existing.length} 条，当前最大顺序号 ${maxSeq}`);

const created = [];
const skipped = [];

for (const drawingNo of drawingNos) {
  const rows = gtRows.filter((r) => r.drawing_no === drawingNo && r.truth_status === 'present');
  const partName = rows.find((r) => r.field_key === 'part_name')?.truth_value || null;
  const material = rows.find((r) => r.field_key === 'material')?.truth_value || null;

  const dup = await rest(`drawings?select=id,drawing_no&drawing_no=eq.${encodeURIComponent(drawingNo)}&limit=1`);
  if (dup.length) {
    skipped.push(`${drawingNo}（已存在图纸 ${dup[0].id}）`);
    continue;
  }

  if (dryRun) {
    created.push({ cardNo: `2340-${String(++maxSeq).padStart(4, '0')}`, drawingNo, fields: rows.length });
    continue;
  }

  // 1) 图纸：合成图，状态直接给 reviewed（字段是"已确认的真值"）
  const [drawing] = await rest('drawings', {
    method: 'POST',
    headers: { ...H, Prefer: 'return=representation' },
    body: JSON.stringify({
      drawing_no: drawingNo,
      part_name: partName,
      drawing_version: rows.find((r) => r.field_key === 'drawing_version')?.truth_value || null,
      file_name: `${drawingNo}.png`,
      file_path: `calibration/${drawingNo}.png`,
      mime_type: 'image/png',
      size_bytes: 0,
      page_count: 1,
      status: 'reviewed',
      ocr_engine: 'synthetic-gt',
      uploaded_by: 'calibration-seed',
    }),
  });

  // 2) 字段：真值即确认值；absent 的不落库（= 图上确实没有这个字段）
  const fieldPayload = rows
    .filter((r) => r.truth_value !== '' || r.truth_num !== '')
    .map((r, i) => ({
      drawing_id: drawing.id,
      seq: i + 1,
      field_key: r.field_key,
      field_label: r.field_label,
      field_value: r.truth_value || null,
      raw_text: r.truth_value || null,
      value_type: r.field_key === 'dimension' ? 'dimension' : r.truth_num ? 'number' : 'text',
      value_num: numOrNull(r.truth_num),
      tol_upper: numOrNull(r.truth_tol_upper),
      tol_lower: numOrNull(r.truth_tol_lower),
      unit: r.truth_unit || null,
      is_key_field: r.is_key === 'Y',
      confidence: 1,
      review_status: 'confirmed',
      reviewed_by: 'calibration-seed',
      reviewed_at: new Date().toISOString(),
      review_note: '合成数据集真值（校准样本）',
      page_no: 1,
    }));
  await rest('drawing_fields', { method: 'POST', headers: { ...H, Prefer: 'return=minimal' }, body: JSON.stringify(fieldPayload) });

  // 3) 定稿卡：只有编号/身份/状态，工序不生成（校准只用摘要向量）
  const cardNo = `2340-${String(++maxSeq).padStart(4, '0')}`;
  await rest('process_cards', {
    method: 'POST',
    headers: { ...H, Prefer: 'return=minimal' },
    body: JSON.stringify({
      drawing_id: drawing.id,
      card_no: cardNo,
      card_version: 1,
      status: 'locked',
      generated_by_ai: false,
      model_used: 'synthetic-gt',
      confirmed_by: 'calibration-seed',
      confirmed_at: new Date().toISOString(),
      locked_at: new Date().toISOString(),
      created_by: 'calibration-seed',
      rule_check: { note: '校准样本：字段来自合成数据集真值，未经大模型生成' },
    }),
  });

  created.push({ cardNo, drawingNo, fields: fieldPayload.length, partName, material });
  process.stdout.write('.');
}

console.log('');
console.log(`新建 ${created.length} 张，跳过 ${skipped.length} 张`);
if (created.length) console.table(created.slice(0, 5));
for (const s of skipped) console.log('  跳过：', s);
if (!dryRun && created.length) {
  console.log('\n下一步：启动实例后 POST /api/admin/backfill-embeddings 把向量写进池子，再跑 scripts/calibrate-similar.mjs');
}
