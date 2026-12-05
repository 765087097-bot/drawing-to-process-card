/**
 * 第 8 步端到端联调：锁定后导出 + 哈希校验 + 打印视图 + 指标看板。
 *
 * 用 DWG-0002 走一遍：确认字段 → 生成 → 未锁定导出被拒 → 三级签审锁定
 * → 导出 CSV（校验哈希）→ 篡改工序后导出被拒 → 还原后可再次导出
 * → 打印页可访问 → 指标看板可访问。
 *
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
    'drawings?select=id,drawing_no,file_name&uploaded_by=neq.seed-history&file_name=like.DWG-0002*&limit=1'
  )
)[0];
if (!drawing) throw new Error('找不到 DWG-0002 样图');
console.log(`\n===== ${drawing.drawing_no} | ${drawing.file_name} =====`);

const fields = await rest(`drawing_fields?select=id,field_value,value_num&drawing_id=eq.${drawing.id}&order=seq`);
const updates = fields.map((f) => ({
  id: f.id,
  action: f.field_value === null && f.value_num === null ? 'reject' : 'confirm',
}));
if (!(await api(`/api/drawings/${drawing.id}/review`, 'POST', { updates })).json.ok) {
  throw new Error('字段核对失败');
}
if (!(await api(`/api/drawings/${drawing.id}/review`, 'POST', { finish: true })).json.ok) {
  throw new Error('完成核对失败');
}
const gen = await api(`/api/drawings/${drawing.id}/generate`, 'POST');
if (!gen.json.ok) throw new Error(`生成失败：${gen.json.message}`);
const cardId = gen.json.cardId;
const cardNo = gen.json.cardNo;
console.log(`生成：${cardNo} v${gen.json.cardVersion}，${gen.json.stepCount} 道工序`);

// 1. 未锁定导出必须被拒
let res = await fetch(`${BASE}/api/cards/${cardId}/export?format=csv`);
check('未锁定导出被拒', res.status === 409, `${res.status}`);

// 2. 确认工序 + 三级签审
const steps = await rest(`process_steps?select=id,step_content&card_id=eq.${cardId}&order=seq`);
for (const s of steps) {
  const r = await api(`/api/cards/${cardId}/steps/${s.id}`, 'PATCH', { step_status: 'confirmed' });
  if (!r.json.ok) throw new Error(`确认工序失败：${r.json.message}`);
}
let r = await api(`/api/cards/${cardId}/signoff`, 'POST', { role: 'author', action: 'submit', actor: 'pe01' });
if (r.json.status !== 'pending_review') throw new Error(`提交失败：${r.json.message}`);
r = await api(`/api/cards/${cardId}/signoff`, 'POST', { role: 'reviewer', action: 'approve', actor: 're01' });
if (r.json.status !== 'pending_approve') throw new Error(`审核失败：${r.json.message}`);
r = await api(`/api/cards/${cardId}/signoff`, 'POST', { role: 'approver', action: 'approve', actor: 'bo01' });
check('完成三级签审并锁定', r.json.status === 'locked', `${r.status} ${r.json.status ?? r.json.message}`);
const locked = (await rest(`process_cards?select=status,lock_hash&id=eq.${cardId}`))[0];

// 3. 导出 CSV
res = await fetch(`${BASE}/api/cards/${cardId}/export?format=csv`);
const bytes = new Uint8Array(await res.arrayBuffer());
const csv = new TextDecoder('utf-8').decode(bytes);
check('锁定后导出成功', res.status === 200, `${res.status}`);
check('CSV 带 UTF-8 BOM', bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf, `前 3 字节 ${[...bytes.slice(0, 3)].map((b) => b.toString(16)).join(' ')}`);
check('CSV 含卡号与版本', csv.includes(cardNo) && csv.includes('"v1"'), cardNo);
check('CSV 含内容哈希', csv.includes(locked.lock_hash), `${locked.lock_hash.slice(0, 16)}…`);
check('CSV 含全部工序号', steps.length > 0 && csv.includes('"05"') && csv.includes('"30"'), `${steps.length} 道`);
const afterExport = (await rest(`process_cards?select=status,exported_at&id=eq.${cardId}`))[0];
check('导出后状态变为 exported', afterExport.status === 'exported' && !!afterExport.exported_at, afterExport.status);

// 4. 篡改工序后导出必须被拒
const originalRaw = steps[0].step_content;
await rest(`process_steps?id=eq.${steps[0].id}`, {
  method: 'PATCH',
  body: JSON.stringify({ step_content: `${originalRaw ?? ''}（篡改验证）` }),
});
res = await fetch(`${BASE}/api/cards/${cardId}/export?format=csv`);
const tamperBody = await res.json().catch(() => ({}));
check('锁定后篡改内容，导出被拒', res.status === 409 && /哈希/.test(tamperBody.message ?? ''), `${res.status} ${tamperBody.message ?? ''}`);
await rest(`process_steps?id=eq.${steps[0].id}`, {
  method: 'PATCH',
  body: JSON.stringify({ step_content: originalRaw }),
});
res = await fetch(`${BASE}/api/cards/${cardId}/export?format=csv`);
check('还原内容后可再次导出', res.status === 200, `${res.status}`);

// 5. 打印视图
hd: {
  const page = await fetch(`${BASE}/cards/${cardId}/print`);
  const html = (await page.text()).replace(/<!--[\s\S]*?-->/g, '');
  check('打印页可访问', page.status === 200, `${page.status}`);
  check('打印页含抬头与哈希', html.includes('机械加工工序卡') && html.includes(locked.lock_hash), '');
  check('打印页含三级签字栏', html.includes('工艺员') && html.includes('审核') && html.includes('主管批准'), '');
}

// 6. 指标看板
{
  const page = await fetch(`${BASE}/metrics`);
  const html = (await page.text()).replace(/<!--[\s\S]*?-->/g, '');
  check('指标看板可访问', page.status === 200, `${page.status}`);
  check(
    '看板含关键分区',
    html.includes('图纸确认覆盖') &&
      html.includes('规则校验 R01–R18') &&
      html.includes('驳回率') &&
      html.includes('AI 调用与成本'),
    ''
  );
  check('看板显示分母口径', html.includes('分母'), '');
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败（共 ${pass + fail} 项）`);
process.exitCode = fail === 0 ? 0 : 1;
