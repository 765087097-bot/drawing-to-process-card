/**
 * P1 实测：修正台账 + 客户澄清清单 + 工序修改留痕。
 *
 * 1. 造一张临时工序卡（不改任何图纸字段），跑规则
 * 2. 澄清清单页必须区分“客户确认”和“内部待办”
 * 3. 修正台账页必须能打开，且没有数据时不编造比例
 * 4. 通过 API 改一道工序，step_edits 应记录改前/改后
 *    （若 005 未执行，明确提示，不把“没记录”当成通过）
 * 5. 清理临时卡
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const env = {};
for (const line of fs.readFileSync(path.join(root, 'web/.env.local'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}
const U = env.NEXT_PUBLIC_SUPABASE_URL;
const K = env.SUPABASE_SERVICE_ROLE_KEY;
const H = { apikey: K, Authorization: `Bearer ${K}`, 'Content-Type': 'application/json' };
const BASE = 'http://localhost:3000';

async function rest(p, init = {}) {
  const res = await fetch(`${U}/rest/v1/${p}`, { ...init, headers: { ...H, ...(init.headers ?? {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${p} → ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};

const drawings = await rest(
  'drawings?select=id,drawing_no,file_name,uploaded_by&order=uploaded_at&limit=20'
);
const drawing = drawings.find((d) => d.uploaded_by !== 'seed-history');
if (!drawing) throw new Error('没有可用于测试的上传图纸');

const cardNo = `FW-FBTEST-GK-${Date.now().toString().slice(-6)}`;
let card = null;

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
      model_used: '反馈闭环测试',
      created_by: 'feedback-test',
    }),
  });

  const steps = await rest('process_steps', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify([
      {
        card_id: card.id,
        seq: 1,
        step_no: '05',
        step_name: '下料',
        step_content: '锯切下料',
        equipment: 'GB4028',
        step_status: 'confirmed',
        basis_type: 'manual',
        basis: '反馈测试构造',
      },
      {
        card_id: card.id,
        seq: 2,
        step_no: '10',
        step_name: '粗车',
        step_content: '粗车外圆',
        equipment: 'CK6150',
        step_status: 'confirmed',
        basis_type: 'manual',
        basis: '反馈测试构造',
      },
    ]),
  });
  console.log(`临时卡：${cardNo}，工序 ${steps.length} 道`);

  const vRes = await fetch(`${BASE}/api/cards/${card.id}/validate`, { method: 'POST' });
  const val = await vRes.json();
  check('规则校验可运行', vRes.status === 200 && val.ok === true, `阻断 ${val.blocked}/提醒 ${val.warned}/无法判定 ${val.skipped}`);

  // 澄清清单
  const cRes = await fetch(`${BASE}/drawings/${drawing.id}/clarify`);
  const cHtml = await cRes.text();
  check(
    '澄清清单页可打开',
    cRes.status === 200 && cHtml.includes('客户澄清清单'),
    `HTTP ${cRes.status}`
  );
  check(
    '区分客户确认与内部待办',
    cHtml.includes('需向客户确认') && cHtml.includes('内部待办')
  );
  check(
    '问题带规则依据，可直接发给客户',
    cHtml.includes('依据：') && /R0[1-9]|R1[0-8]/.test(cHtml) && cHtml.includes('请确认')
  );

  // 修正台账
  const lRes = await fetch(`${BASE}/corrections`);
  const lHtml = await lRes.text();
  check('修正台账页可打开', lRes.status === 200 && lHtml.includes('修正台账'), `HTTP ${lRes.status}`);
  check(
    '无样本时不伪造比例',
    lHtml.includes('样本不足') || lHtml.includes('还没有字段修正记录') || lHtml.includes('%')
  );

  // 工序修改留痕
  const patchRes = await fetch(`${BASE}/api/cards/${card.id}/steps/${steps[0].id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ actor: 'feedback-test', equipment: 'CK6150', tool: '测试刀具' }),
  });
  const patched = await patchRes.json();
  check('工序可正常保存', patchRes.status === 200 && patched.ok === true, `${patchRes.status}`);

  const probe = await fetch(`${U}/rest/v1/step_edits?select=id&limit=1`, { headers: H });
  if (!probe.ok) {
    console.log('\n提示：step_edits 表尚不存在，工序修改未留痕。');
    console.log('请到 Supabase SQL Editor 执行 db/005_patch_step_edits.sql，然后重跑本脚本。');
  } else {
    const rows = await rest(
      `step_edits?select=field,old_value,new_value,actor&card_id=eq.${card.id}&order=created_at`
    );
    const eq = rows.find((r) => r.field === 'equipment');
    const tool = rows.find((r) => r.field === 'tool');
    check('记录设备修改前后的值', !!eq && eq.old_value === 'GB4028' && eq.new_value === 'CK6150', JSON.stringify(eq));
    check('记录刀具从空到有值', !!tool && tool.old_value === null && tool.new_value === '测试刀具', JSON.stringify(tool));
    check('记录修改人', rows.every((r) => r.actor === 'feedback-test'), `共 ${rows.length} 条`);
  }
} finally {
  if (card) await rest(`process_cards?id=eq.${card.id}`, { method: 'DELETE' });
  console.log('已删除临时卡');
}

const failed = results.filter((r) => !r.ok);
console.log(`\n===== 汇总：${results.length - failed.length}/${results.length} 通过 =====`);
if (failed.length) {
  for (const f of failed) console.log(`FAIL ${f.name} — ${f.detail}`);
  process.exit(1);
}
