/**
 * 第 7 步端到端联调：三级签审 + 锁定 + 改版。
 *
 * 用一张真实样图走完整流程：
 *   生成 → 未确认直接提交被拒 → 逐条确认 → 工艺员提交 → 审核人=提交人被拒
 *   → 审核通过 → 主管=审核人被拒 → 主管驳回 → 重新提交 → 重新审核 → 批准锁定
 *   → 锁定后编辑被拒 → 改版新建 v2 → 旧版仍锁定 → 再生成被拒
 *
 * 字段确认仍由脚本代点，属于联调手段，不是人工核对结论。
 * 跑完用 node _work/test_step5.mjs --revert-only 还原样图并删除测试卡。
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
  const res = await fetch(`${url}/rest/v1/${pathname}`, { ...init, headers: { ...H, ...(init.headers ?? {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${pathname} → ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

async function api(pathname, method = 'POST', body) {
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

let pass = 0;
let fail = 0;
function check(name, cond, detail = '') {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}${detail ? `：${detail}` : ''}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `：${detail}` : ''}`);
  }
}

const drawing = (
  await rest(
    'drawings?select=id,drawing_no,file_name,status&uploaded_by=neq.seed-history&file_name=like.DWG-0002*&limit=1'
  )
)[0];
if (!drawing) throw new Error('找不到 DWG-0002 样图');

console.log(`\n===== ${drawing.drawing_no} | ${drawing.file_name} =====`);
const fields = await rest(
  `drawing_fields?select=id,field_value,value_num&drawing_id=eq.${drawing.id}&order=seq`
);
const updates = fields.map((f) => ({
  id: f.id,
  action: f.field_value === null && f.value_num === null ? 'reject' : 'confirm',
}));
const reviewed = await api(`/api/drawings/${drawing.id}/review`, 'POST', { updates });
if (!reviewed.json.ok) throw new Error(`字段核对失败：${reviewed.json.message}`);
const finished = await api(`/api/drawings/${drawing.id}/review`, 'POST', { finish: true });
if (!finished.json.ok) throw new Error(`完成核对失败：${finished.json.message}`);
console.log(`字段：确认 ${updates.filter((u) => u.action === 'confirm').length} 项，图上无此项 ${updates.filter((u) => u.action === 'reject').length} 项`);

const gen = await api(`/api/drawings/${drawing.id}/generate`, 'POST');
if (!gen.json.ok) throw new Error(`生成失败：${gen.json.message}`);
const cardId = gen.json.cardId;
console.log(`生成：${gen.json.cardNo} v${gen.json.cardVersion}，${gen.json.stepCount} 道工序；规则 阻断${gen.json.rules?.blocked ?? '—'} / 无法判定${gen.json.rules?.skipped ?? '—'}`);
if ((gen.json.rules?.blocked ?? 0) > 0) throw new Error('这张图有规则阻断，换一张或先修规则');

const steps = await rest(`process_steps?select=id,step_no,step_name,step_status&card_id=eq.${cardId}&order=seq`);

// 1. 未确认就提交：应被拒
let r = await api(`/api/cards/${cardId}/signoff`, 'POST', { role: 'author', action: 'submit', actor: 'pe01' });
check('未确认工序直接提交被拒', r.status === 409 && /未确认/.test(r.json.message), `${r.status} ${r.json.message ?? ''}`);

// 2. 逐条确认
let confirmOk = 0;
for (const s of steps) {
  const res = await api(`/api/cards/${cardId}/steps/${s.id}`, 'PATCH', { step_status: 'confirmed' });
  if (res.json.ok) confirmOk++;
}
check('逐条确认全部工序', confirmOk === steps.length, `${confirmOk}/${steps.length}`);
const afterConfirm = (await rest(`process_cards?select=status&id=eq.${cardId}`))[0];
check('确认后卡片进入 editing', afterConfirm.status === 'editing', afterConfirm.status);

// 3. 工艺员提交
r = await api(`/api/cards/${cardId}/signoff`, 'POST', { role: 'author', action: 'submit', actor: 'pe01', comment: '已逐条核对' });
check('工艺员提交审核', r.status === 200 && r.json.status === 'pending_review', `${r.status} ${r.json.status ?? r.json.message}`);

// 4. 提交人自己审核：应被拒
r = await api(`/api/cards/${cardId}/signoff`, 'POST', { role: 'reviewer', action: 'approve', actor: 'pe01' });
check('审核人=提交人被拒', r.status === 403, `${r.status} ${r.json.message ?? ''}`);

// 5. 审核通过
r = await api(`/api/cards/${cardId}/signoff`, 'POST', { role: 'reviewer', action: 'approve', actor: 're01', comment: '工序顺序与检验项符合要求' });
check('审核通过 → pending_approve', r.status === 200 && r.json.status === 'pending_approve', `${r.status} ${r.json.status ?? r.json.message}`);

// 6. 审核人自己批准：应被拒
r = await api(`/api/cards/${cardId}/signoff`, 'POST', { role: 'approver', action: 'approve', actor: 're01' });
check('批准人=审核人被拒', r.status === 403, `${r.status} ${r.json.message ?? ''}`);

// 7. 主管驳回，必须填理由
r = await api(`/api/cards/${cardId}/signoff`, 'POST', { role: 'approver', action: 'reject', actor: 'bo01' });
check('驳回不写理由被拒', r.status === 400, `${r.status} ${r.json.message ?? ''}`);
r = await api(`/api/cards/${cardId}/signoff`, 'POST', { role: 'approver', action: 'reject', actor: 'bo01', comment: '去毛刺工时需重新核定' });
check('主管驳回 → rejected', r.status === 200 && r.json.status === 'rejected', `${r.status} ${r.json.status ?? r.json.message}`);

// 8. 重新提交 → 新一轮审核
r = await api(`/api/cards/${cardId}/signoff`, 'POST', { role: 'author', action: 'submit', actor: 'pe01', comment: '已按驳回意见复核' });
check('驳回后重新提交', r.status === 200 && r.json.status === 'pending_review', `${r.status} ${r.json.status ?? r.json.message}`);
r = await api(`/api/cards/${cardId}/signoff`, 'POST', { role: 'reviewer', action: 'approve', actor: 're02', comment: '第二轮审核通过' });
check('新一轮审核通过', r.status === 200 && r.json.status === 'pending_approve', `${r.status} ${r.json.status ?? r.json.message}`);

// 9. 主管批准并锁定
r = await api(`/api/cards/${cardId}/signoff`, 'POST', { role: 'approver', action: 'approve', actor: 'bo01', comment: '同意执行' });
check('主管批准 → locked', r.status === 200 && r.json.status === 'locked', `${r.status} ${r.json.status ?? r.json.message}`);

const lockedCard = (
  await rest(`process_cards?select=status,lock_hash,locked_at,confirmed_by&id=eq.${cardId}`)
)[0];
check('锁定写入内容哈希', typeof lockedCard.lock_hash === 'string' && lockedCard.lock_hash.length === 64, `${lockedCard.lock_hash?.slice(0, 16)}…`);
check('锁定记录批准人', lockedCard.confirmed_by === 'bo01' && !!lockedCard.locked_at, lockedCard.confirmed_by ?? '');

const signoffs = await rest(`card_signoffs?select=role,action,actor,comment,created_at&card_id=eq.${cardId}&order=created_at`);
check('签审流水完整（6 条）', signoffs.length === 6, signoffs.map((s) => `${s.role}:${s.action}`).join(' → '));

// 10. 页面渲染
const pageHtml = (await (await fetch(`${BASE}/drawings/${drawing.id}/card`)).text()).replace(/<!--[\s\S]*?-->/g, '');
check('页面出现三级签审面板', pageHtml.includes('三级签审'));
check('页面显示已锁定', pageHtml.includes('已锁定（可下发）'));
check('页面显示内容哈希', pageHtml.includes(lockedCard.lock_hash.slice(0, 16)));

// 11. 锁定后编辑应被拒
r = await api(`/api/cards/${cardId}/steps/${steps[0].id}`, 'PATCH', { step_content: '锁定后非法修改' });
check('锁定后编辑被拒', r.status === 409, `${r.status} ${r.json.message ?? ''}`);

// 12. 改版：原因太短应被拒
r = await api(`/api/cards/${cardId}/revise`, 'POST', { reason: '改一下', actor: 'pe01' });
check('改版原因过短被拒', r.status === 400, `${r.status} ${r.json.message ?? ''}`);
r = await api(`/api/cards/${cardId}/revise`, 'POST', {
  reason: '主管驳回后客户补充螺纹公差要求，需同步调整工序参数',
  actor: 'pe01',
});
check('发起改版成功', r.status === 200 && r.json.cardVersion === 2, `${r.status} v${r.json.cardVersion ?? '?'} ${r.json.message ?? ''}`);
const v2Id = r.json.cardId;

const cards = await rest(`process_cards?select=id,card_no,card_version,status,supersedes_card_id,change_reason&drawing_id=eq.${drawing.id}&order=card_version`);
const v1 = cards.find((c) => c.id === cardId);
const v2 = cards.find((c) => c.id === v2Id);
check('旧版保持 locked', v1?.status === 'locked', v1?.status ?? '');
check('新版为 draft', v2?.status === 'draft', v2?.status ?? '');
check('新版记录被替代版本', v2?.supersedes_card_id === cardId, v2?.supersedes_card_id ?? '');
check('新版记录改版原因', (v2?.change_reason ?? '').length >= 5, v2?.change_reason ?? '');
const v2Steps = await rest(`process_steps?select=id,step_status&card_id=eq.${v2Id}`);
check('工序复制完整', v2Steps.length === steps.length, `${v2Steps.length}/${steps.length}`);
check('新版工序全部待确认', v2Steps.every((s) => s.step_status === 'draft'), v2Steps.map((s) => s.step_status).join(','));

// 13. 有未完成新版时不能重复改版
r = await api(`/api/cards/${cardId}/revise`, 'POST', { reason: '再次改版，应该被拦截', actor: 'pe01' });
check('存在未完成新版时拒绝再次改版', r.status === 409, `${r.status} ${r.json.message ?? ''}`);

// 14. 有改版草稿时不能重新生成
r = await api(`/api/drawings/${drawing.id}/generate`, 'POST');
check('有签审中/改版草稿时禁止重新生成', r.status === 409, `${r.status} ${r.json.message ?? ''}`);

console.log(`\n结果：${pass} 通过 / ${fail} 失败（共 ${pass + fail} 项）`);
process.exitCode = fail === 0 ? 0 : 1;
