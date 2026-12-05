/**
 * 第 5 步：把飞沃 24 道工序导入为「已确认历史卡」。
 *
 * 数据来源：_work/ds2/工序卡.csv（24 行）、图纸清单.csv、图纸特征提取.csv
 * 导入结果：3 张 locked 工序卡（DWG-001 法兰盘 9 道 / DWG-002 轴套 8 道 / DWG-003 连接板 7 道）
 * 可重复执行：按 uploaded_by='seed-history' 先清理再导入，不影响真实上传的图纸。
 *
 * 注意：历史卡是"过去已人工确认的工艺"，所以 step_status=confirmed、卡状态=locked，
 * basis_type=manual（依据是人工确认，不是 AI 推导），并写清来源文件便于追溯。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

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
  const res = await fetch(`${url}/rest/v1/${pathname}`, {
    ...init,
    headers: { ...H, ...(init.headers ?? {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${pathname} → ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

/** 极简 CSV 解析：支持双引号包裹与转义双引号 */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        cell += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (c !== '\r') {
      cell += c;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  const header = rows.shift().map((h) => h.replace(/^\uFEFF/, '').trim());
  return rows
    .filter((r) => r.some((x) => x.trim() !== ''))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()])));
}

const numOrNull = (v) => {
  if (!v || v === '-' || v === '—') return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};
const textOrNull = (v) => (v && v !== '-' && v !== '—' ? v : null);

/** 直接调百炼（种子脚本不经过 Next.js，因此自己写一条最小请求） */
async function embed(text) {
  const base = (env.EMBEDDING_BASE_URL || '').replace(/\/+$/, '');
  const model = env.EMBEDDING_MODEL || 'text-embedding-v3';
  const dim = Number(env.EMBEDDING_DIM || 1024);
  if (!base || !env.EMBEDDING_API_KEY) return null;
  const res = await fetch(`${base}/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.EMBEDDING_API_KEY}` },
    body: JSON.stringify({ model, input: [text], dimensions: dim, encoding_format: 'float' }),
  });
  const bodyText = await res.text();
  if (!res.ok) {
    console.log(`  embedding 失败 HTTP ${res.status}：${bodyText.slice(0, 200)}`);
    return null;
  }
  const v = JSON.parse(bodyText).data?.[0]?.embedding;
  if (!v || v.length !== dim) {
    console.log(`  embedding 维度不符：${v?.length} ≠ ${dim}`);
    return null;
  }
  return v;
}

const stepsCsv = parseCsv(fs.readFileSync(path.join(root, '_work/ds2/工序卡.csv'), 'utf8'));
const listCsv = parseCsv(fs.readFileSync(path.join(root, '_work/ds2/图纸清单.csv'), 'utf8'));
const featCsv = parseCsv(fs.readFileSync(path.join(root, '_work/ds2/图纸特征提取.csv'), 'utf8'));

const byDrawing = new Map();
for (const s of stepsCsv) {
  const no = s['图号'];
  if (!byDrawing.has(no)) byDrawing.set(no, []);
  byDrawing.get(no).push(s);
}

function featureOf(no, field) {
  const row = featCsv.find((f) => f['图号'] === no && f['字段'] === field);
  return row?.['识别值'] ?? null;
}

const CUSTOMER = Object.fromEntries(listCsv.map((r) => [r['图号'], r['客户编号']]));
const PART = Object.fromEntries(listCsv.map((r) => [r['图号'], r['零件名称']]));
const MATERIAL = Object.fromEntries(listCsv.map((r) => [r['图号'], r['材料牌号']]));
const VERSION = Object.fromEntries(listCsv.map((r) => [r['图号'], r['版本']]));
const ROUGHNESS = Object.fromEntries(listCsv.map((r) => [r['图号'], r['表面粗糙度_Ra']]));

// ---------- 0. 清理旧的种子数据 ----------
const oldDrawings = await rest('drawings?select=id&uploaded_by=eq.seed-history');
if (oldDrawings.length > 0) {
  const ids = oldDrawings.map((d) => d.id);
  await rest(`process_cards?drawing_id=in.(${ids.join(',')})`, { method: 'DELETE' });
  await rest(`drawings?uploaded_by=eq.seed-history`, { method: 'DELETE' });
  console.log(`清理旧种子图纸 ${ids.length} 张`);
}

const summary = [];

for (const [drawingNo, rows] of byDrawing) {
  const partName = PART[drawingNo] ?? rows[0]['零件名称'];
  const material = MATERIAL[drawingNo] ?? null;
  const cardNo = `FW-${drawingNo.replace(/-/g, '').toUpperCase()}-GK-001`;
  const createdAt = '2026-10-18T08:00:00+08:00';

  // ---------- 1. 历史图纸主表（不是上传件，file_path 指向来源标记，不产生 Storage 对象） ----------
  const [drawing] = await rest('drawings', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      drawing_no: drawingNo,
      part_name: partName,
      drawing_version: VERSION[drawingNo] ?? null,
      customer_code: CUSTOMER[drawingNo] ?? null,
      file_name: `[历史导入] ${drawingNo} ${partName} 图纸与工序卡`,
      file_path: `seed/history/${drawingNo}.csv`,
      mime_type: 'text/csv',
      size_bytes: 0,
      page_count: 1,
      status: 'confirmed',
      ocr_engine: null,
      uploaded_by: 'seed-history',
      uploaded_at: createdAt,
    }),
  });

  // ---------- 2. 历史图纸的已确认字段（供后续相似检索与生成参考） ----------
  const fieldDefs = [
    ['drawing_no', '图号/零件号', drawingNo, false],
    ['part_name', '零件名称', partName, false],
    ['drawing_version', '图纸版本', VERSION[drawingNo] ?? null, true],
    ['material', '材料牌号', material, true],
    ['surface_roughness', '表面粗糙度', ROUGHNESS[drawingNo] ?? null, true],
    ['surface_treatment', '表面处理', featureOf(drawingNo, '表面处理'), false],
    ['heat_treatment', '热处理', featureOf(drawingNo, '热处理'), false],
  ].filter(([, , v]) => v);

  await rests('drawing_fields', fieldDefs.map(([field_key, field_label, value, isKey], i) => ({
    drawing_id: drawing.id,
    seq: i + 1,
    field_key,
    field_label,
    field_value: value,
    raw_text: value,
    value_type: 'text',
    is_key_field: Boolean(isKey),
    confidence: null,
    review_status: 'confirmed',
    reviewed_by: 'seed-history',
    reviewed_at: createdAt,
  })));

  // ---------- 3. 工序卡（locked） ----------
  const stepPayload = rows
    .sort((a, b) => Number(a['工序号']) - Number(b['工序号']))
    .map((s, i) => ({
      seq: i + 1,
      step_no: s['工序号'],
      step_name: s['工序名称'],
      step_content: textOrNull(s['工序内容']),
      equipment: textOrNull(s['设备型号']),
      fixture: textOrNull(s['夹具']),
      tool: textOrNull(s['刀具']),
      gauge: textOrNull(s['量具']),
      spindle_rpm: numOrNull(s['主轴转速_rpm']),
      feed_rate: numOrNull(s['进给_mm每转']),
      cut_depth: numOrNull(s['切深_mm']),
      cooling: textOrNull(s['冷却方式']),
      unit_time_min: numOrNull(s['单件工时_min']),
      setup_time_min: numOrNull(s['准备工时_min']),
      inspection_item: textOrNull(s['检验项']),
      inspection_method: textOrNull(s['检验方法']),
      first_article: s['首件检验'] === '是',
      patrol_freq: textOrNull(s['巡检频次']),
      operator: textOrNull(s['操作者']),
      basis_type: 'manual',
      basis: `历史已确认工序卡 ${cardNo} 第 ${s['工序号']} 道（来源 _work/ds2/工序卡.csv，生效日期 ${s['生效日期']}）`,
      basis_ref: { source: '_work/ds2/工序卡.csv', drawing_no: drawingNo, step_no: s['工序号'] },
      step_status: 'confirmed',
      modified_by: 'seed-history',
      modified_at: createdAt,
    }));

  const hashSteps = stepPayload.map((s) => ({
    seq: s.seq,
    step_no: s.step_no,
    step_name: s.step_name,
    step_content: s.step_content,
    equipment: s.equipment,
    fixture: s.fixture,
    tool: s.tool,
    gauge: s.gauge,
    spindle_rpm: s.spindle_rpm,
    feed_rate: s.feed_rate,
    cut_depth: s.cut_depth,
    cooling: s.cooling,
    unit_time_min: s.unit_time_min,
    setup_time_min: s.setup_time_min,
    inspection_item: s.inspection_item,
    inspection_method: s.inspection_method,
    first_article: s.first_article,
    patrol_freq: s.patrol_freq,
    operator: s.operator,
  }));

  // 必须与 web/lib/process/signoff.ts 的 computeLockHash 完全一致（字段与顺序），
  // 否则导入的卡在导出时会因哈希不一致被拒绝。
  const lockHash = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        card_no: cardNo,
        card_version: 1,
        drawing_id: drawing.id,
        steps: hashSteps,
      })
    )
    .digest('hex');

  const [card] = await rest('process_cards', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      drawing_id: drawing.id,
      card_no: cardNo,
      card_version: 1,
      status: 'locked',
      generated_by_ai: false,
      model_used: 'history-import',
      similar_cases: { method: 'history-import', note: '飞沃历史已确认工序卡导入', cases: [] },
      confirmed_by: 'seed-history',
      confirmed_at: createdAt,
      locked_at: createdAt,
      lock_hash: lockHash,
      created_by: 'seed-history',
      created_at: createdAt,
    }),
  });

  await rests('process_steps', stepPayload.map((s) => ({ ...s, card_id: card.id })));

  // ---------- 4. 历史卡向量（供第 5 步向量检索；格式与 lib/process/generate.ts 的摘要一致） ----------
  const summaryText = [
    partName,
    material,
    null,
    featureOf(drawingNo, '热处理'),
    featureOf(drawingNo, '表面处理'),
    ROUGHNESS[drawingNo],
  ]
    .filter(Boolean)
    .join('；');
  const vector = await embed(summaryText);
  if (vector) {
    await rest(`process_cards?id=eq.${card.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ embedding: JSON.stringify(vector) }),
    });
    console.log(`  向量已写入（${vector.length} 维）：${summaryText}`);
  } else {
    console.log(`  ⚠ 向量未写入（embedding 不可用），该卡只能被结构化检索命中`);
  }

  summary.push({ drawingNo, partName, cardNo, steps: stepPayload.length });
  console.log(`导入 ${drawingNo} ${partName}：${cardNo}，${stepPayload.length} 道工序`);
}

async function rests(table, rows) {
  if (!rows || rows.length === 0) return;
  await rest(table, { method: 'POST', body: JSON.stringify(rows) });
}

const allSteps = await rest('process_steps?select=id&limit=1000');
const allCards = await rest('process_cards?select=id,card_no,status&limit=1000');
console.log('\n汇总：');
for (const s of summary) console.log(`  ${s.cardNo} | ${s.partName} | ${s.steps} 道`);
console.log(`process_cards = ${allCards.length}，process_steps = ${allSteps.length}`);
