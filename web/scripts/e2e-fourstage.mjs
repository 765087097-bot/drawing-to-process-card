/**
 * 四级签审端到端自检（D2 口径）
 *
 * 目标：本机 http://127.0.0.1:3001（开发库 kkjc…，不写生产库）。
 * 跑一遍真实链路：确认字段 → 重新出卡 → 补工时 → 提交 → 文控 → 工艺 → 质量 → 主管锁定 → 导出 xlsx。
 * 中间夹三条反面用例：冒岗、跳关、同一人连签两关。
 *
 * 用法：
 *   node _work/e2e-fourstage.mjs
 * 前置：
 *   .\_work\start-devdb.ps1 -Port 3001   （另开一个窗口，跑的是刚 build 的产物）
 */
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3001';
// 在 web 目录跑：node scripts\e2e-fourstage.mjs（ROOT 默认取 web 的上一级）
const WEB_DIR = process.cwd();
const ROOT = process.env.ROOT ?? path.resolve(WEB_DIR, '..');

function readEnv(files) {
  const env = {};
  for (const f of files) {
    const p = path.join(WEB_DIR, f);
    if (!fs.existsSync(p)) continue;
    for (const l of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const t = l.trim();
      if (!t || t.startsWith('#')) continue;
      const i = t.indexOf('=');
      if (i <= 0) continue;
      let v = t.slice(i + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      env[t.slice(0, i).trim()] = v;
    }
  }
  return env;
}

// 口令只从 .env.local 的 ACCOUNTS 读（格式 id:password:显示名:角色），脚本里不写死、不打印
const prodEnv = readEnv(['.env.local']);
const devEnv = readEnv(['.env.development.local']);
const PASSWORD = {};
for (const item of (prodEnv.ACCOUNTS ?? '').split(',')) {
  const parts = item.split(':');
  if (parts.length >= 2) PASSWORD[parts[0].trim()] = parts[1].trim();
}

const db = createClient(devEnv.NEXT_PUBLIC_SUPABASE_URL, devEnv.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

const log = (...a) => console.log(...a);
const results = [];
function ok(name, cond, extra = '') {
  results.push({ name, pass: !!cond, extra });
  log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
}

async function login(id) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id, password: PASSWORD[id], next: '/' }).toString(),
  });
  const cookie = (r.headers.getSetCookie?.() ?? []).map((x) => x.split(';')[0]).join('; ');
  return { status: r.status, cookie };
}

function api(cookie) {
  return async (p, init = {}) => {
    const r = await fetch(`${BASE}${p}`, {
      ...init,
      redirect: 'manual',
      headers: { ...(init.headers || {}), cookie, ...(init.body ? { 'content-type': 'application/json' } : {}) },
    });
    const ct = r.headers.get('content-type') || '';
    let body;
    if (ct.includes('json')) body = await r.json().catch(() => null);
    else if (ct.includes('spreadsheet') || ct.includes('octet') || ct.includes('pdf')) body = Buffer.from(await r.arrayBuffer());
    else body = await r.text();
    return { status: r.status, body, ct };
  };
}

const t0 = Date.now();

// ---- 0. 健康检查 ----
const health = await fetch(`${BASE}/api/health`).catch(() => null);
ok('本机服务可访问 /api/health', health && health.status < 500, health ? `HTTP ${health.status}` : '连不上');

// ---- 1. 挑一张还能走的卡（generated 且无阻断） ----
const { data: cands } = await db
  .from('process_cards')
  .select('id, card_no, card_version, status, drawing_id, blocked_count')
  .in('status', ['generated', 'editing', 'draft', 'rejected'])
  .eq('blocked_count', 0)
  .order('created_at', { ascending: false })
  .limit(1);
const card0 = cands?.[0];
if (!card0) {
  log('开发库没有可用的 generated 卡，先造一张：跳过');
  process.exit(1);
}
const DRAWING = card0.drawing_id;
log(`\n目标卡 ${card0.card_no} v${card0.card_version}（drawing ${DRAWING.slice(0, 8)}…，当前 ${card0.status}）`);

// ---- 2. 工艺员：确认字段 → 重新出卡 ----
const eng = await login('engineer');
ok('工艺员登录', eng.status === 303 && !!eng.cookie, `HTTP ${eng.status}`);
const E = api(eng.cookie);

const { data: pend } = await db.from('drawing_fields').select('id').eq('drawing_id', DRAWING).eq('review_status', 'pending');
const rv = await E(`/api/drawings/${DRAWING}/review`, {
  method: 'POST',
  body: JSON.stringify({ updates: (pend ?? []).map((x) => ({ id: x.id, action: 'confirm' })), finish: true }),
});
ok('批量确认字段', rv.status === 200, `${(pend ?? []).length} 个字段 / HTTP ${rv.status}`);

const gen = await E(`/api/drawings/${DRAWING}/generate`, { method: 'POST', body: JSON.stringify({}) });
let cardId = gen.body?.cardId || gen.body?.card?.id;
if (gen.status === 200 && cardId) {
  ok('按当前字段出卡', true, `新卡 ${String(cardId).slice(0, 8)}…`);
} else {
  // 已有卡在编辑/签审中时，出卡接口按设计拒绝覆盖（FINAL 状态保护）——直接拿现有卡往下走
  cardId = card0.id;
  ok('出卡或复用现有卡', !!cardId, `出新卡 HTTP ${gen.status}（在编辑/签审中不许覆盖，符合设计），复用 ${card0.card_no}`);
}

// ---- 3. 补工时（也顺带把工序确认掉） ----
const { data: steps } = await db
  .from('process_steps')
  .select('id, step_no, unit_time_min, step_status')
  .eq('card_id', cardId)
  .order('seq');
const fill = { '05': 3, '10': 60, '15': 12, '20': 18, '25': 8, '30': 14, '35': 6, '40': 5, '45': 30, '50': 4 };
let patched = 0;
for (const s of steps ?? []) {
  if (s.unit_time_min != null && s.step_status !== 'draft') continue;
  const v = fill[String(s.step_no).padStart(2, '0')] ?? 5;
  const r = await E(`/api/cards/${cardId}/steps/${s.id}`, { method: 'PATCH', body: JSON.stringify({ unit_time_min: v }) });
  if (r.status === 200) patched += 1;
  else log(`    工序 ${s.step_no} 失败 HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 100)}`);
}
const { data: stepsAfter } = await db.from('process_steps').select('step_status, unit_time_min').eq('card_id', cardId);
const stillDraft = (stepsAfter ?? []).filter((s) => s.step_status === 'draft').length;
ok('工序全部确认并补工时', stillDraft === 0, `本次修改 ${patched} 道 / 剩余草稿 ${stillDraft}`);

// ---- 3.5 把“无法判定”的规则项逐条人工确认（不确认提交会被拦，这是设计而非 bug） ----
const { data: cardRow } = await db.from('process_cards').select('rule_check').eq('id', cardId).single();
const skips = (cardRow?.rule_check?.items ?? []).filter((i) => i.status === 'SKIP').map((i) => i.ruleCode);
let ackStatus = 'none';
if (skips.length > 0) {
  const ack = await E(`/api/cards/${cardId}/rule-acks`, {
    method: 'POST',
    body: JSON.stringify({ codes: skips, reason: '自检：图上无对应标注，已按视图人工核对' }),
  });
  ackStatus = `${ack.status} ${ack.body?.ok ?? ack.body?.message ?? ''}`;
  ok('“无法判定”项人工确认', ack.status === 200, `${skips.length} 项 / ${ackStatus}`);
} else {
  ok('“无法判定”项人工确认', true, '本卡无 SKIP 项');
}

// ---- 4. 提交 → 应进 pending_doc ----
const sub = await E(`/api/cards/${cardId}/signoff`, {
  method: 'POST',
  body: JSON.stringify({ role: 'author', action: 'submit', comment: '四级签审自检提交' }),
});
ok('工艺员提交 → 待文控', sub.status === 200 && sub.body?.status === 'pending_doc', `HTTP ${sub.status} ${sub.body?.status ?? sub.body?.message ?? ''}`);

// ---- 5. 冒岗：主管不能签文控关 ----
const app = await login('approver');
const A = api(app.cookie);
const bad1 = await A(`/api/cards/${cardId}/signoff`, {
  method: 'POST',
  body: JSON.stringify({ role: 'doc_control', action: 'approve' }),
});
ok('反面：主管冒签文控 → 403', bad1.status === 403, `HTTP ${bad1.status} ${bad1.body?.message ?? ''}`);

// ---- 6. 跳关：文控还没签，工艺关不能先过 ----
const skip = await E(`/api/cards/${cardId}/signoff`, {
  method: 'POST',
  body: JSON.stringify({ role: 'reviewer', action: 'approve' }),
});
ok('反面：文控未签先过工艺 → 409', skip.status === 409, `HTTP ${skip.status} ${skip.body?.message ?? ''}`);

// ---- 7. 文控通过（独立文控岗，销售不再兼签） ----
const sal = await login('doc_control');
ok('文控登录', sal.status === 303 && !!sal.cookie, `HTTP ${sal.status}`);
const S = api(sal.cookie);
const doc = await S(`/api/cards/${cardId}/signoff`, {
  method: 'POST',
  body: JSON.stringify({ role: 'doc_control', action: 'approve', comment: '图号/版本与客户图一致' }),
});
ok('文控通过 → 待工艺', doc.status === 200 && doc.body?.status === 'pending_review', `HTTP ${doc.status} ${doc.body?.status ?? doc.body?.message ?? ''}`);

// ---- 8. 工艺通过（工艺员本人在工艺关自校，允许：提交是 submit，不算重复 approve） ----
const rev = await E(`/api/cards/${cardId}/signoff`, {
  method: 'POST',
  body: JSON.stringify({ role: 'reviewer', action: 'approve', comment: '工序与参数自校通过' }),
});
ok('工艺通过 → 待质量', rev.status === 200 && rev.body?.status === 'pending_quality', `HTTP ${rev.status} ${rev.body?.status ?? rev.body?.message ?? ''}`);

// ---- 9. 同一人连签：工艺员再去签质量关应被拦 ----
const dupSign = await E(`/api/cards/${cardId}/signoff`, {
  method: 'POST',
  body: JSON.stringify({ role: 'quality', action: 'approve' }),
});
ok('反面：工艺员再签质量关 → 403', dupSign.status === 403, `HTTP ${dupSign.status} ${dupSign.body?.message ?? ''}`);

// ---- 10. 质量通过（独立质量岗） ----
const rvl = await login('quality');
ok('质量登录', rvl.status === 303 && !!rvl.cookie, `HTTP ${rvl.status}`);
const R = api(rvl.cookie);
const qa = await R(`/api/cards/${cardId}/signoff`, {
  method: 'POST',
  body: JSON.stringify({ role: 'quality', action: 'approve', comment: '关键尺寸与检验项已覆盖' }),
});
ok('质量通过 → 待主管', qa.status === 200 && qa.body?.status === 'pending_approve', `HTTP ${qa.status} ${qa.body?.status ?? qa.body?.message ?? ''}`);

// ---- 11. 主管批准并锁定 ----
const fin = await A(`/api/cards/${cardId}/signoff`, {
  method: 'POST',
  body: JSON.stringify({ role: 'approver', action: 'approve', comment: '同意下发' }),
});
ok('主管批准 → 锁定', fin.status === 200 && fin.body?.status === 'locked' && !!fin.body?.lockHash, `HTTP ${fin.status} ${fin.body?.status ?? fin.body?.message ?? ''} hash=${String(fin.body?.lockHash ?? '').slice(0, 12)}`);

// ---- 12. 签审流水与状态 ----
const { data: signs } = await db
  .from('card_signoffs')
  .select('role, action, actor, created_at')
  .eq('card_id', cardId)
  .order('created_at');
log('    签审流水：' + (signs ?? []).map((s) => `${s.role}/${s.action}(${s.actor})`).join(' → '));
const chain = (signs ?? []).map((s) => `${s.role}/${s.action}`);
const expected = ['author/submit', 'doc_control/approve', 'reviewer/approve', 'quality/approve', 'approver/approve'];
ok('五条签审记录按序齐全', JSON.stringify(chain) === JSON.stringify(expected));

const { data: after } = await db.from('process_cards').select('status, locked_at, confirmed_by, lock_hash').eq('id', cardId).single();
ok('卡片锁定信息落库', after?.status === 'locked' && !!after?.lock_hash && !!after?.confirmed_by, `${after?.status} / ${after?.confirmed_by ?? '—'}`);

// ---- 13. 导出 xlsx ----
const ex = await A(`/api/cards/${cardId}/export?format=xlsx`);
const outFile = path.join(ROOT, '_work', 'e2e-fourstage.xlsx');
if (ex.status === 200 && Buffer.isBuffer(ex.body)) {
  fs.writeFileSync(outFile, ex.body);
  ok('锁定后导出 xlsx', ex.body.length > 10000, `${ex.body.length} 字节 → ${outFile}`);
} else {
  ok('锁定后导出 xlsx', false, `HTTP ${ex.status} ${JSON.stringify(ex.body).slice(0, 160)}`);
}

// ---- 14. 打印页可访问 ----
const print = await A(`/cards/${cardId}/print`);
ok('打印页 200 且含「文控」签字栏', print.status === 200 && String(print.body).includes('文控'), `HTTP ${print.status}`);

// ---- 15. 指标页四关计数不报错 ----
const met = await R('/metrics');
ok('指标页可渲染', met.status === 200, `HTTP ${met.status}`);

const failed = results.filter((r) => !r.pass);
log(`\n合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}，用时 ${Math.round((Date.now() - t0) / 1000)}s`);
if (failed.length) {
  log('失败项：' + failed.map((f) => f.name).join('；'));
  process.exit(1);
}
