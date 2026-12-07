/**
 * 链路自检：确认字段 → 重新出卡 → 填工时 → 提交 → 审核 → 批准 → 导出
 * 目标：本机 3001（开发库）。只做自检，不写入生产库。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

const BASE = 'http://127.0.0.1:3001';
const DRAWING = '3e1f2af1-238c-4272-90a5-e3ddf48250cd';

const env = {};
for (const f of ['.env.local', '.env.development.local']) {
  const p = path.join(process.cwd(), f);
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
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

async function login(id, password) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id, password, next: '/' }).toString(),
  });
  const c = r.headers.getSetCookie?.() ?? [];
  const cookie = c.map((x) => x.split(';')[0]).join('; ');
  return { status: r.status, cookie, loc: r.headers.get('location') };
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
    else if (ct.includes('spreadsheet') || ct.includes('octet')) body = Buffer.from(await r.arrayBuffer());
    else body = (await r.text()).slice(0, 200);
    return { status: r.status, body };
  };
}

const log = (...a) => console.log(...a);
const t0 = Date.now();

// ---- 1. 工艺员登录，确认剩余待确认字段 ----
const eng = await login('engineer', 'Eng-26-Pcs-82');
log(`[1] 工艺员登录 -> ${eng.status}`);
const E = api(eng.cookie);

const { data: pend } = await db.from('drawing_fields').select('id,field_key').eq('drawing_id', DRAWING).eq('review_status', 'pending');
log(`[2] 待确认字段 ${pend.length} 个：${pend.map((x) => x.field_key).join(',')}`);
const upd = pend.map((x) => ({ id: x.id, action: 'confirm' }));
const rv = await E(`/api/drawings/${DRAWING}/review`, { method: 'POST', body: JSON.stringify({ updates: upd, finish: true }) });
log(`[3] 批量确认 -> ${rv.status} ${JSON.stringify(rv.body).slice(0, 160)}`);

// ---- 2. 重新出卡（字段确认后必须重出，旧卡指纹失效）----
const gen = await E(`/api/drawings/${DRAWING}/generate`, { method: 'POST', body: JSON.stringify({}) });
log(`[4] 重新出卡 -> ${gen.status} ${JSON.stringify(gen.body).slice(0, 200)}`);
const cardId = gen.body?.cardId || gen.body?.card?.id;

// ---- 3. 填工时 ----
const { data: steps } = await db.from('process_steps').select('id,step_no,unit_time_min,step_status,step_name').eq('card_id', cardId).order('seq');
const noTime = steps.filter((s) => s.unit_time_min == null);
log(`[5] 工序 ${steps.length} 道，缺工时 ${noTime.length} 道`);
const fill = { '05': 3, '10': 60, '15': 12, '20': 18, '25': 8, '30': 14, '35': 6, '40': 5, '45': 30, '50': 4 };
let okCount = 0;
for (const s of noTime) {
  const v = fill[String(s.step_no).padStart(2, '0')] ?? 5;
  const r = await E(`/api/cards/${cardId}/steps/${s.id}`, { method: 'PATCH', body: JSON.stringify({ unit_time_min: v }) });
  if (r.status === 200) okCount++;
  else log(`    工序 ${s.step_no} 填工时失败 ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
}
log(`[6] 工时补齐 ${okCount}/${noTime.length}`);

// ---- 4. 提交审核 ----
const sub = await E(`/api/cards/${cardId}/signoff`, { method: 'POST', body: JSON.stringify({ role: 'author', action: 'submit', comment: '自检提交' }) });
log(`[7] 工艺员提交 -> ${sub.status} ${JSON.stringify(sub.body).slice(0, 200)}`);

// ---- 5. 越权反面测试：审核员冒充工艺员提交 / 主管冒充审核员批准 ----
const rev = await login('reviewer', 'Rev-26-Pcs-45');
const R = api(rev.cookie);
const bad1 = await R(`/api/cards/${cardId}/signoff`, { method: 'POST', body: JSON.stringify({ role: 'author', action: 'submit' }) });
log(`[8] 审核员冒提交 -> ${bad1.status} ${JSON.stringify(bad1.body).slice(0, 140)}`);
const app = await login('approver', 'App-26-Pcs-19');
const A = api(app.cookie);
const bad2 = await A(`/api/cards/${cardId}/signoff`, { method: 'POST', body: JSON.stringify({ role: 'reviewer', action: 'approve' }) });
log(`[9] 主管冒审核 -> ${bad2.status} ${JSON.stringify(bad2.body).slice(0, 140)}`);

// ---- 6. 审核通过 ----
const apr = await R(`/api/cards/${cardId}/signoff`, { method: 'POST', body: JSON.stringify({ role: 'reviewer', action: 'approve', comment: '自检审核通过' }) });
log(`[10] 审核员通过 -> ${apr.status} ${JSON.stringify(apr.body).slice(0, 200)}`);

// ---- 7. 主管批准并锁定 ----
const fin = await A(`/api/cards/${cardId}/signoff`, { method: 'POST', body: JSON.stringify({ role: 'approver', action: 'approve', comment: '自检批准' }) });
log(`[11] 主管批准 -> ${fin.status} ${JSON.stringify(fin.body).slice(0, 200)}`);

const { data: after } = await db.from('process_cards').select('status,signed_at,locked_at').eq('id', cardId).single();
const { data: signs } = await db.from('card_signoffs').select('role,action,actor,comment').eq('card_id', cardId).order('created_at');
log(`[12] 卡状态 ${JSON.stringify(after)}  签审记录 ${JSON.stringify(signs)}`);

// ---- 8. 导出 xlsx ----
const outFile = path.join(process.cwd(), '..', '_work', 'e2e-selfcheck.xlsx');
const ex = await A(`/api/cards/${cardId}/export?format=xlsx`);
if (ex.status === 200 && Buffer.isBuffer(ex.body)) {
  fs.writeFileSync(outFile, ex.body);
  log(`[13] 导出 xlsx -> 200，${ex.body.length} 字节，${outFile}`);
} else {
  log(`[13] 导出失败 -> ${ex.status} ${JSON.stringify(ex.body).slice(0, 200)}`);
}

// ---- 9. 非锁定态导出应被拦 ----
const { data: other } = await db.from('process_cards').select('id,status,card_no').eq('drawing_id', '3359c208-bd84-4ce3-84b4-191028199cb4').limit(1);
if (other?.[0]) {
  const ex2 = await A(`/api/cards/${other[0].id}/export?format=pdf`);
  log(`[14] 非锁定卡(${other[0].card_no}/${other[0].status})导出 PDF -> ${ex2.status} ${JSON.stringify(ex2.body).slice(0, 160)}`);
}

log(`用时 ${Math.round((Date.now() - t0) / 1000)}s`);
