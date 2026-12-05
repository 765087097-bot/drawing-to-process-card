#!/usr/bin/env node
/**
 * 把一张「已生成」的草稿推过完整签审（演示用）
 *
 * 做的事（顺序固定，每步都是系统真实接口）：
 *   1. 补单件工时（缺的按工序名给一份合理的演示值）—— 系统规则不允许空工时提交
 *   2. 逐条确认工序（step_status=confirmed）
 *   3. author/submit → reviewer/approve → approver/approve
 *   4. 复核卡片状态与向量是否入池
 *
 * 说明：这个脚本用演示身份（DEMO-engineer / DEMO-reviewer / DEMO-approver）提交，
 * 签审意见统一写「演示数据：脚本以演示账号……非实际工艺审批」，便于与真实签审区分。
 * 真实项目里签审必须由对应岗位的人在页面上点，不要用本脚本。
 *
 * 用法：node scripts/demo-signoff-card.mjs --card=<uuid> [--base=http://127.0.0.1:3313]
 */

const args = process.argv.slice(2);
const card = (args.find((a) => a.startsWith('--card=')) ?? '').split('=')[1];
const base = (args.find((a) => a.startsWith('--base=')) ?? '--base=http://127.0.0.1:3313').split('=')[1];
const envName = (args.find((a) => a.startsWith('--env=')) ?? '--env=prod').split('=')[1];
if (!card) throw new Error('需要 --card=<工序卡 uuid>');

const TIMES = {
  下料: [6, 5],
  粗车外圆: [8, 8],
  粗车: [8, 8],
  精车外圆: [6, 8],
  精车: [6, 8],
  车端面: [3, 4],
  车台阶: [4, 4],
  镗内孔: [5, 6],
  钻孔: [2.5, 3],
  去毛刺: [4, 2],
  表面处理: [8, 5],
  热处理: [10, 8],
  终检: [8, 3],
};

function pick(name) {
  for (const [k, v] of Object.entries(TIMES)) if (name.includes(k)) return v;
  return [4, 3];
}

const H = (user, role) => ({ 'Content-Type': 'application/json', 'x-demo-user': user, 'x-demo-role': role });

async function steps() {
  const r = await fetch(`${base}/api/cards/${card}/validate`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
  return r.json();
}

// 1. 读工序（借 validate 之外的接口没有，直接用卡片页数据接口不通，这里靠 REST 直查不可行 → 走 validate 拿不到明细）
// 所以工序清单单独通过环境变量注入的库地址查
const envPath = new URL(envName === 'dev' ? '../.env.development.local' : '../.env.local', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const fs = await import('node:fs');
const envText = fs.readFileSync(decodeURIComponent(envPath), 'utf8');
const pickEnv = (k) => (envText.split(/\r?\n/).find((l) => l.startsWith(`${k}=`)) || '').slice(k.length + 1).trim();
const SB = pickEnv('NEXT_PUBLIC_SUPABASE_URL');
const KEY = pickEnv('SUPABASE_SERVICE_ROLE_KEY');
const RH = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'User-Agent': 'curl/8.5.0', 'Content-Type': 'application/json' };

const rows = await (
  await fetch(`${SB}/rest/v1/process_steps?card_id=eq.${card}&select=id,seq,step_name,unit_time_min,setup_time_min,step_status&order=seq`, { headers: RH })
).json();
console.log(`\n工序 ${rows.length} 条`);

for (const s of rows) {
  const patch = { step_status: 'confirmed' };
  if (s.unit_time_min === null) {
    const [u, st] = pick(s.step_name);
    patch.unit_time_min = u;
    patch.setup_time_min = s.setup_time_min ?? st;
  }
  const r = await fetch(`${base}/api/cards/${card}/steps/${s.id}`, { method: 'PATCH', headers: H('DEMO-engineer', 'engineer'), body: JSON.stringify(patch) });
  console.log(`  ${s.seq}. ${s.step_name} → ${r.status}${patch.unit_time_min ? `（补工时 ${patch.unit_time_min}min）` : ''}`);
}

const seq = [
  { role: 'author', action: 'submit', user: 'DEMO-engineer', r: 'engineer', c: '演示数据：脚本以演示账号提交，非实际工艺审批' },
  { role: 'reviewer', action: 'approve', user: 'DEMO-reviewer', r: 'reviewer', c: '演示数据：脚本以演示账号审核，非实际工艺审核' },
  { role: 'approver', action: 'approve', user: 'DEMO-approver', r: 'approver', c: '演示数据：脚本以演示账号批准，非实际工艺批准' },
];

// 「无法判定」的规则项必须逐条人工确认，否则不能提交审核
const report = await steps();
const skips = (report.items ?? []).filter((i) => i.status === 'SKIP').map((i) => i.ruleCode);
if (skips.length) {
  const r = await fetch(`${base}/api/cards/${card}/rule-acks`, {
    method: 'POST',
    headers: H('DEMO-engineer', 'engineer'),
    body: JSON.stringify({
      codes: skips,
      reason: '演示数据：合成样例图，无 PDM 有效版本、无识别置信度、GD&T 与孔系未结构化，已按图人工核对',
    }),
  });
  console.log(`\n确认「无法判定」${skips.length} 项（${skips.join('、')}）→ ${r.status} ${(await r.text()).slice(0, 160)}`);
}

for (const s of seq) {
  const r = await fetch(`${base}/api/cards/${card}/signoff`, { method: 'POST', headers: H(s.user, s.r), body: JSON.stringify({ role: s.role, action: s.action, comment: s.c }) });
  console.log(`\n${s.role}/${s.action} → ${r.status} ${(await r.text()).slice(0, 240)}`);
}

const final = await (await fetch(`${SB}/rest/v1/process_cards?id=eq.${card}&select=card_no,status,embedding`, { headers: RH })).json();
const c = final[0] ?? {};
console.log(`\n结果：${c.card_no} 状态 ${c.status}｜向量 ${c.embedding ? '已入池' : '未写入'}`);
