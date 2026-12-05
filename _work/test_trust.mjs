/**
 * 信任闭环实测：SKIP（无法判定）必须人工确认才能提交。
 *
 * 场景（全部走真实 API + 真实数据库，不 mock）：
 *   1. 造一张可编辑的测试卡（临时确认 material / drawing_version 两个字段）
 *   2. 跑规则 → 应无阻断、有 SKIP
 *   3. 未确认直接提交 → 必须 409，并点名“无法判定”
 *   4. 批量确认所有 SKIP → 成功
 *   5. 改图纸版本号（模拟依据变化）→ 重跑规则 → R01 确认失效，其余仍有效
 *   6. 此时提交 → 必须 409 且只点名 R01
 *   7. 还原版本号 → 重新确认 R01 → 提交成功
 *   8. 校验 rule_check.acks 与当前 SKIP 一一对应
 * 最后删除测试卡并还原字段，不污染样例数据。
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
const BASE = 'http://localhost:3000';

async function rest(pathname, init = {}) {
  const res = await fetch(`${url}/rest/v1/${pathname}`, {
    ...init,
    headers: { ...H, ...(init.headers ?? {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${pathname} → ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

// ---------- 选一张有 material / drawing_version 的图纸 ----------
const drawings = await rest('drawings?select=id,drawing_no,file_name,uploaded_by&limit=20');
let picked = null;
// 只用真实上传的样图，不动历史导入卡（seed-history）的字段状态
for (const d of drawings.filter((x) => x.uploaded_by !== 'seed-history')) {
  const fields = await rest(
    `drawing_fields?select=id,field_key,field_value,corrected_value,review_status,reviewed_by,reviewed_at&drawing_id=eq.${d.id}`
  );
  const mat = fields.find((f) => f.field_key === 'material' && (f.field_value || f.corrected_value));
  const ver = fields.find((f) => f.field_key === 'drawing_version' && (f.field_value || f.corrected_value));
  if (mat && ver) {
    picked = { drawing: d, fields };
    break;
  }
}
if (!picked) throw new Error('找不到同时有 material 和 drawing_version 的图纸，无法构造测试卡');

const { drawing, fields } = picked;
console.log(`使用图纸：${drawing.drawing_no ?? drawing.file_name}（${fields.length} 个字段）`);

// 记录原始字段状态，最后原样还原
const originalFields = fields.map((f) => ({
  id: f.id,
  review_status: f.review_status,
  corrected_value: f.corrected_value,
  reviewed_by: f.reviewed_by ?? null,
  reviewed_at: f.reviewed_at ?? null,
}));

const matRow = fields.find((f) => f.field_key === 'material');
const verRow = fields.find((f) => f.field_key === 'drawing_version');
const verValue = verRow.corrected_value ?? verRow.field_value;

// 只保留 material / drawing_version 为已确认，其余临时置为 pending，保证结果可复现
for (const f of fields) {
  const confirm = f.id === matRow.id || f.id === verRow.id;
  await rest(`drawing_fields?id=eq.${f.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      review_status: confirm ? 'confirmed' : 'pending',
      corrected_value: confirm ? (f.id === verRow.id ? verValue : null) : null,
      reviewed_by: confirm ? 'trust-test' : null,
      reviewed_at: confirm ? new Date().toISOString() : null,
    }),
  });
}

const cardNo = `FW-TRUSTTEST-GK-${Date.now().toString().slice(-6)}`;
let card = null;

const stepRows = [
  { seq: 1, step_no: '05', step_name: '下料', step_content: '锯切下料', equipment: 'GB4028' },
  { seq: 2, step_no: '10', step_name: '粗车', step_content: '粗车外圆', equipment: 'CK6150' },
  {
    seq: 3,
    step_no: '15',
    step_name: '精车',
    step_content: '精车外圆至图纸尺寸',
    equipment: 'CK6150',
    inspection_item: '外圆尺寸',
    inspection_method: '千分尺',
    first_article: true,
  },
  {
    seq: 4,
    step_no: '20',
    step_name: '终检',
    step_content: '按图纸终检',
    equipment: '检验台',
    inspection_item: '尺寸/外观',
    inspection_method: '千分尺/目视',
    first_article: true,
  },
].map((s) => ({
  seq: s.seq,
  step_no: s.step_no,
  step_name: s.step_name,
  step_content: s.step_content ?? null,
  equipment: s.equipment ?? null,
  inspection_item: s.inspection_item ?? null,
  inspection_method: s.inspection_method ?? null,
  first_article: s.first_article ?? null,
  step_status: 'confirmed',
  basis_type: 'manual',
  basis: '信任闭环测试构造',
}));

async function validate() {
  const res = await fetch(`${BASE}/api/cards/${card.id}/validate`, { method: 'POST' });
  const j = await res.json();
  if (!res.ok || !j.ok) throw new Error(`校验失败：${j.message}`);
  return j;
}
async function submit() {
  const res = await fetch(`${BASE}/api/cards/${card.id}/signoff`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: 'author', action: 'submit', actor: 'trust-author', comment: '' }),
  });
  return { status: res.status, body: await res.json() };
}
async function ack(codes, reason) {
  const res = await fetch(`${BASE}/api/cards/${card.id}/rule-acks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ codes, actor: 'trust-author', reason }),
  });
  return { status: res.status, body: await res.json() };
}

try {
  [card] = await rest('process_cards', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      drawing_id: drawing.id,
      card_no: cardNo,
      card_version: 1,
      status: 'draft',
      generated_by_ai: false,
      model_used: '信任闭环测试',
      created_by: 'trust-test',
    }),
  });
  console.log(`测试卡：${cardNo} ${card.id}`);
  await rest('process_steps', {
    method: 'POST',
    body: JSON.stringify(stepRows.map((s) => ({ ...s, card_id: card.id }))),
  });

  // 1
  let report = await validate();
  check('校验可运行且无阻断', report.blocked === 0, `阻断 ${report.blocked}，无法判定 ${report.skipped}`);
  check('存在“无法判定”项', report.skipped > 0, `${report.skipped} 项`);
  const skips = report.items.filter((i) => i.status === 'SKIP');

  // 页面渲染：确认面板必须真的出现在工序卡页（服务端渲染）
  const pageRes = await fetch(`${BASE}/drawings/${drawing.id}/card`);
  const html = await pageRes.text();
  check(
    '工序卡页面渲染“无法判定”确认面板',
    pageRes.status === 200 && html.includes('需人工确认') && html.includes('确认选中的'),
    `HTTP ${pageRes.status}`
  );

  // 2 未确认提交
  let r = await submit();
  check(
    '未确认 SKIP 时提交被拒',
    r.status === 409 && /无法判定/.test(r.body.message),
    `${r.status} ${r.body.message ?? ''}`
  );

  // 3 批量确认
  let a = await ack(skips.map((s) => s.ruleCode), '测试确认：相关数据源未接入，已按图纸人工核对');
  check('批量确认 SKIP 成功', a.status === 200 && a.body.ok === true, `待确认剩余 ${a.body.pending?.length ?? '—'}`);
  check('确认后无待确认项', Array.isArray(a.body.pending) && a.body.pending.length === 0);

  // 4 依据变化：改图纸版本号
  await rest(`drawing_fields?id=eq.${verRow.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ corrected_value: `${verValue}-TRUSTTEST` }),
  });
  report = await validate();
  const r01 = report.items.find((i) => i.ruleCode === 'R01');
  const r04 = report.items.find((i) => i.ruleCode === 'R04');
  check(
    '版本号变化后 R01 依据随之变化',
    r01?.status === 'SKIP' && r01.detail.includes('TRUSTTEST'),
    r01?.detail
  );
  check('未受影响的 R04 依据保持不变', r04?.status === 'SKIP');

  r = await submit();
  check(
    '依据变化后提交被拒且只点名 R01',
    r.status === 409 && /R01/.test(r.body.message) && !/R04/.test(r.body.message),
    `${r.status} ${r.body.message ?? ''}`
  );

  // 5 还原版本号 → 重新确认 R01
  await rest(`drawing_fields?id=eq.${verRow.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ corrected_value: verValue }),
  });
  report = await validate();
  a = await ack(['R01'], '测试确认：版本号已与客户图纸核对一致，PDM 未接入');
  check('重新确认 R01 成功', a.status === 200 && a.body.ok === true);

  // 6 提交成功
  r = await submit();
  check(
    '全部 SKIP 已确认后可提交',
    r.status === 200 && r.body.ok === true && r.body.status === 'pending_review',
    `${r.status} ${r.body.message ?? r.body.status ?? ''}`
  );

  // 7 落库校验
  const [saved] = await rest(`process_cards?select=status,rule_check&id=eq.${card.id}`);
  const savedSkips = (saved.rule_check.items ?? []).filter((i) => i.status === 'SKIP');
  const savedAcks = saved.rule_check.acks ?? [];
  const coverage = savedSkips.every((i) =>
    savedAcks.some((x) => x.code === i.ruleCode && x.detail === i.detail)
  );
  check('卡片状态已进入待审核', saved.status === 'pending_review', saved.status);
  check(
    '落库确认记录覆盖全部当前 SKIP',
    coverage && savedAcks.length === savedSkips.length,
    `SKIP ${savedSkips.length} / 确认 ${savedAcks.length}`
  );
  check(
    '每条确认都有具体人和理由',
    savedAcks.every((x) => x.actor && x.actor.trim() && x.reason && x.reason.trim().length >= 4)
  );
} finally {
  // 清理：删测试卡（级联工序/签审），还原字段
  if (card) await rest(`process_cards?id=eq.${card.id}`, { method: 'DELETE' });
  for (const f of originalFields) {
    await rest(`drawing_fields?id=eq.${f.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        review_status: f.review_status,
        corrected_value: f.corrected_value,
        reviewed_by: f.reviewed_by,
        reviewed_at: f.reviewed_at,
      }),
    });
  }
  console.log('已删除测试卡并还原字段');
}

const failed = results.filter((x) => !x.ok);
console.log(`\n===== 汇总：${results.length - failed.length}/${results.length} 通过 =====`);
if (failed.length) {
  for (const f of failed) console.log(`FAIL ${f.name} — ${f.detail}`);
  process.exit(1);
}
