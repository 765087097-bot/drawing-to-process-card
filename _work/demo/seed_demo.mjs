// 演示数据：复制 BD-001558/B2 的字段与工序，生成两张 DEMO 图纸与两张卡。
//   DEMO-1001：字段已核对 → 卡 pending_review（工艺员已提交，等审核）
//   DEMO-2001：同一零件前一版 → 卡 locked（三级签审完成）
// 只用于演示，字段值按 GT 修正过；指标页会计入，清理用 cleanup_demo.mjs。
// 用法：node _work/demo/seed_demo.mjs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const root = process.cwd();
const webDir = path.join(root, 'web');
const require = createRequire(path.join(webDir, 'package.json'));
const { createClient } = require('@supabase/supabase-js');

function loadEnv(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

const env = loadEnv(path.join(webDir, '.env.local'));
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

const SRC_DRAWING = '3f713b5a-bb9e-460c-a25d-2822a22b893a'; // BD-001558/B2
const DEMO_NOS = ['DEMO-1001', 'DEMO-2001'];
const ENGINEER = '工艺-王';
const REVIEWER = '审核-赵';
const APPROVER = '批准-陈';
const SALES = '销售-李';

// 按 GT 修正的字段（field_value 保留 AI 原值，corrected_value 放人工修正值）
const FIXES = {
  drawing_no: 'DEMO-1001',
  part_name: 'BUSHING METALLIZED',
  surface_roughness: 'Ra 6.3',
  thread: 'M30×3.5-6H (ISO 965-1)',
};

function fieldSetHash(rows) {
  const parts = [];
  for (const f of rows) {
    if (f.review_status === 'pending' || f.review_status === 'rejected') continue;
    if (f.field_key === 'dimension') {
      if (f.value_num === null) continue;
      parts.push(['dimension', f.value_num, f.tol_upper ?? '', f.tol_lower ?? '', f.unit ?? ''].join('|'));
      continue;
    }
    const value = String(f.corrected_value ?? f.field_value ?? '').trim();
    if (!value && f.value_num === null) continue;
    parts.push([f.field_key, value].join('|'));
  }
  parts.sort();
  return crypto.createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
}

function computeLockHash(card, steps) {
  const payload = {
    card_no: card.card_no,
    card_version: card.card_version,
    drawing_id: card.drawing_id,
    steps: steps.map((s) => ({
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
    })),
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

async function cleanup() {
  const { data: olds } = await db.from('drawings').select('id').in('drawing_no', DEMO_NOS);
  if (!olds?.length) return;
  const ids = olds.map((d) => d.id);
  await db.from('process_cards').delete().in('drawing_id', ids);
  await db.from('drawings').delete().in('id', ids);
  console.log(`清理旧演示数据 ${ids.length} 张图`);
}

function strip(row, keys) {
  const out = { ...row };
  for (const k of keys) delete out[k];
  return out;
}

async function main() {
  await cleanup();

  const { data: src, error: sErr } = await db.from('drawings').select('*').eq('id', SRC_DRAWING).maybeSingle();
  if (sErr || !src) throw new Error(`源图纸读取失败：${sErr?.message ?? '不存在'}`);

  const { data: srcFields, error: fErr } = await db
    .from('drawing_fields')
    .select('*')
    .eq('drawing_id', SRC_DRAWING)
    .order('seq');
  if (fErr || !srcFields?.length) throw new Error(`源字段读取失败：${fErr?.message ?? '为空'}`);

  const { data: srcCard, error: cErr } = await db
    .from('process_cards')
    .select('*')
    .eq('drawing_id', SRC_DRAWING)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (cErr || !srcCard) throw new Error(`源工序卡读取失败：${cErr?.message ?? '不存在'}`);

  const { data: srcSteps, error: stErr } = await db
    .from('process_steps')
    .select('*')
    .eq('card_id', srcCard.id)
    .order('seq');
  if (stErr || !srcSteps?.length) throw new Error(`源工序读取失败：${stErr?.message ?? '为空'}`);

  const now = Date.now();
  const iso = (offsetH) => new Date(now + offsetH * 3600 * 1000).toISOString();

  async function makeDrawing(no, status, uploadedAt, extra) {
    const row = strip(src, ['id', 'created_at', 'updated_at']);
    const { data, error } = await db
      .from('drawings')
      .insert({
        ...row,
        drawing_no: no,
        part_name: 'BUSHING METALLIZED',
        drawing_version: 'B2',
        status,
        uploaded_by: SALES,
        uploaded_at: uploadedAt,
        parse_started_at: uploadedAt,
        parse_finished_at: uploadedAt,
        ...extra,
      })
      .select('id')
      .single();
    if (error) throw new Error(`建演示图纸 ${no} 失败：${error.message}`);
    return data.id;
  }

  async function makeFields(drawingId, drawingNo) {
    const rows = srcFields.map((f) => {
      const rec = strip(f, ['id', 'drawing_id', 'route', 'created_at', 'updated_at']);
      const fix = f.field_key === 'drawing_no' ? drawingNo : FIXES[f.field_key];
      const empty = rec.field_value === null && rec.value_num === null;
      return {
        ...rec,
        drawing_id: drawingId,
        review_status: empty ? 'rejected' : fix ? 'corrected' : 'confirmed',
        corrected_value: fix ?? null,
        reviewed_by: ENGINEER,
        reviewed_at: iso(-4),
        review_note: empty ? '演示数据：图上无此项' : f.field_key === 'drawing_no' ? '演示数据：改用 DEMO 图号' : null,
      };
    });
    const { error } = await db.from('drawing_fields').insert(rows);
    if (error) throw new Error(`写演示字段失败：${error.message}`);
    return rows;
  }

  async function makeCard(drawingId, cardNo, status, fields, opts) {
    const base = strip(srcCard, ['id', 'created_at', 'updated_at', 'embedding', 'ai_log_id']);
    const oldRule = srcCard.rule_check ?? {};
    const items = (oldRule.items ?? []).filter((i) => i.status !== 'BLOCK');
    const ruleCheck = {
      ...oldRule,
      blocked: 0,
      warned: items.filter((i) => i.status === 'WARN').length,
      passed: items.filter((i) => i.status === 'PASS').length,
      skipped: items.filter((i) => i.status === 'SKIP').length,
      items,
      checkedAt: iso(-4),
      field_set_hash: fieldSetHash(fields),
      demo: true,
    };
    const { data, error } = await db
      .from('process_cards')
      .insert({
        ...base,
        drawing_id: drawingId,
        card_no: cardNo,
        card_version: 1,
        status,
        rule_check: ruleCheck,
        blocked_count: 0,
        warn_count: ruleCheck.warned,
        created_by: ENGINEER,
        ...opts,
      })
      .select('id, card_no, card_version, drawing_id')
      .single();
    if (error) throw new Error(`建演示卡 ${cardNo} 失败：${error.message}`);
    return data;
  }

  async function makeSteps(cardId) {
    const rows = srcSteps.map((s) => ({
      ...strip(s, ['id', 'card_id', 'needs_confirm', 'created_at', 'updated_at']),
      card_id: cardId,
      step_status: 'confirmed',
      modified_by: ENGINEER,
      modified_at: iso(-5),
    }));
    const { data, error } = await db.from('process_steps').insert(rows).select('*').order('seq');
    if (error) throw new Error(`写演示工序失败：${error.message}`);
    return data;
  }

  // ---- DEMO-1001：待审核 ----
  const d1 = await makeDrawing('DEMO-1001', 'card_generated', iso(-6), { error_message: null });
  const f1 = await makeFields(d1, 'DEMO-1001');
  const c1 = await makeCard(d1, 'DEMO-1001-GK-001', 'pending_review', f1, {});
  await makeSteps(c1.id);
  await db.from('card_signoffs').insert({
    card_id: c1.id,
    role: 'author',
    actor: ENGINEER,
    action: 'submit',
    comment: '演示数据：字段已逐项核对，提交审核',
    created_at: iso(-2),
  });

  // ---- DEMO-2001：已锁定 ----
  const d2 = await makeDrawing('DEMO-2001', 'confirmed', iso(-30), { error_message: null });
  const f2 = await makeFields(d2, 'DEMO-2001');
  const c2 = await makeCard(d2, 'DEMO-2001-GK-001', 'locked', f2, {
    confirmed_by: APPROVER,
    confirmed_at: iso(-24),
    locked_at: iso(-24),
  });
  const steps2 = await makeSteps(c2.id);
  const hash = computeLockHash(c2, steps2);
  await db.from('process_cards').update({ lock_hash: hash }).eq('id', c2.id);
  await db.from('card_signoffs').insert([
    { card_id: c2.id, role: 'author', actor: ENGINEER, action: 'submit', comment: '演示数据：首版提交', created_at: iso(-29) },
    { card_id: c2.id, role: 'reviewer', actor: REVIEWER, action: 'approve', comment: '演示数据：审核通过', created_at: iso(-26) },
    { card_id: c2.id, role: 'approver', actor: APPROVER, action: 'approve', comment: '演示数据：批准', created_at: iso(-24) },
  ]);

  console.log('演示数据已生成：');
  console.log(`  DEMO-1001 ${d1}  字段 ${f1.length}  卡 ${c1.card_no} pending_review`);
  console.log(`  DEMO-2001 ${d2}  字段 ${f2.length}  卡 ${c2.card_no} locked  hash=${hash.slice(0, 12)}…`);
  console.log(`  核对页 http://127.0.0.1:3000/drawings/${d1}/review`);
  console.log(`  待审卡 http://127.0.0.1:3000/drawings/${d1}/card`);
  console.log(`  已锁卡 http://127.0.0.1:3000/drawings/${d2}/card`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
