/**
 * 第 5 步端到端联调（3 张真实样图）：
 *   1. 调核对 API 代替工艺员把字段逐项确认（等同人工点击，空值标记"图上无此项"）
 *   2. 调生成 API 出工序卡草稿
 *   3. 打印有分母的实测数据
 *   4. 把 3 张样图还原到"未核对"状态，删除测试生成的草稿，不污染后续人工核对
 *
 * 注意：字段确认是脚本代替人点的，属于联调手段，不是"人工已核对"的结论。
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
const REVERT = process.argv.includes('--revert-only');

async function rest(pathname, init = {}) {
  const res = await fetch(`${url}/rest/v1/${pathname}`, { ...init, headers: { ...H, ...(init.headers ?? {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${pathname} → ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

const drawings = (await rest('drawings?select=id,drawing_no,part_name,status,file_name&uploaded_by=neq.seed-history&order=uploaded_at')).filter(
  (d) => d.status !== 'parsing'
);

async function revert() {
  for (const d of drawings) {
    await rest(`process_cards?drawing_id=eq.${d.id}`, { method: 'DELETE' });
    await rest(`drawings?id=eq.${d.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'parsed' }),
    });
    await rest(`drawing_fields?drawing_id=eq.${d.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ review_status: 'pending', reviewed_by: null, reviewed_at: null, corrected_value: null }),
    });
  }
  console.log('已还原 3 张样图为未核对，并删除测试工序卡');
}

if (REVERT) {
  await revert();
  process.exit(0);
}

const results = [];

for (const d of drawings) {
  console.log(`\n===== ${d.drawing_no} | ${d.file_name} =====`);
  const fields = await rest(
    `drawing_fields?select=id,field_key,field_label,field_value,value_num&drawing_id=eq.${d.id}&order=seq`
  );
  const updates = fields.map((f) => ({
    id: f.id,
    action: f.field_value === null && f.value_num === null ? 'reject' : 'confirm',
  }));
  const reviewRes = await fetch(`${BASE}/api/drawings/${d.id}/review`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ updates }),
  }).then((r) => r.json());
  if (!reviewRes.ok) {
    console.log('核对失败：', reviewRes.message);
    continue;
  }
  const finishRes = await fetch(`${BASE}/api/drawings/${d.id}/review`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ finish: true }),
  }).then((r) => r.json());
  if (!finishRes.ok) {
    console.log('完成核对失败：', finishRes.message);
    continue;
  }
  console.log(`核对：确认 ${updates.filter((u) => u.action === 'confirm').length} 项，图上无此项 ${updates.filter((u) => u.action === 'reject').length} 项 → reviewed`);

  const started = Date.now();
  const res = await fetch(`${BASE}/api/drawings/${d.id}/generate`, {
    method: 'POST',
    signal: AbortSignal.timeout(240000),
  });
  const gen = await res.json();
  if (!res.ok || !gen.ok) {
    console.log(`生成失败（HTTP ${res.status}，${Date.now() - started}ms）：`, gen.message, gen.hint ?? '');
    results.push({ drawing: d.drawing_no, ok: false, message: gen.message });
    continue;
  }

  console.log(
    `生成：${gen.cardNo}，${gen.stepCount} 道工序，${Date.now() - started}ms；依据 历史卡 ${gen.basis.history} / 字段 ${gen.basis.field} / 无依据 ${gen.basis.none}；` +
      `设备 ${gen.equipment.assigned}/${gen.equipment.total}，可用 ${gen.equipment.available}`
  );
  console.log(`检索：${gen.retrieval.note}`);
  if (gen.warnings?.length) console.log('告警：', gen.warnings.join('；'));
  if (gen.issues?.length) console.log('修正：', gen.issues.join('；'));

  if (gen.rules) {
    console.log(
      `规则：阻断 ${gen.rules.blocked} / 提醒 ${gen.rules.warned} / 通过 ${gen.rules.passed} / 无法判定 ${gen.rules.skipped}`
    );
    const [card] = await rest(`process_cards?select=rule_check&id=eq.${gen.cardId}`);
    const items = card?.rule_check?.items ?? [];
    for (const it of items) {
      if (it.status === 'BLOCK' || it.status === 'WARN') {
        console.log(`  [${it.status}] ${it.ruleCode} ${it.name}：${it.detail}`);
      }
    }
  } else {
    console.log('规则：未返回结果（校验失败，需看服务端日志）');
  }

  const steps = await rest(
    `process_steps?select=step_no,step_name,equipment,basis_type,basis,needs_confirm&card_id=eq.${gen.cardId}&order=seq`
  );
  for (const s of steps) {
    console.log(`  ${s.step_no} ${s.step_name} | 设备 ${s.equipment ?? '—'} | ${s.basis_type} | ${s.basis ?? ''}`);
  }

  results.push({ drawing: d.drawing_no, ok: true, ...gen, steps });
}

console.log('\n===== 汇总 =====');
for (const r of results) {
  if (!r.ok) {
    console.log(`${r.drawing}: 失败 ${r.message}`);
    continue;
  }
  console.log(
    `${r.drawing}: ${r.cardNo} ${r.stepCount} 道 | 待确认 ${r.needsConfirm}/${r.stepCount} | 有依据 ${r.stepCount - r.needsConfirm}/${r.stepCount} | 检索 ${r.retrieval.method} 命中 ${r.retrieval.count} | 规则 阻断${r.rules?.blocked ?? '—'}/提醒${r.rules?.warned ?? '—'}/通过${r.rules?.passed ?? '—'}/无法判定${r.rules?.skipped ?? '—'} | tokens ${r.usage.prompt_tokens}+${r.usage.completion_tokens}`
  );
}

fs.writeFileSync(path.join(root, '_work/step5_result.json'), JSON.stringify(results, null, 2));
console.log('\n结果已写入 _work/step5_result.json');
