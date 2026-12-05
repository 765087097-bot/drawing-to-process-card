/**
 * 一次性修复：3 张 seed-history 历史卡的 lock_hash。
 *
 * 背景：导入脚本最初只哈希了工序数组，而系统 computeLockHash 哈希的是
 * {card_no, card_version, drawing_id, steps}，导致历史卡锁定后无法导出。
 *
 * 安全边界：只处理 drawings.uploaded_by = 'seed-history' 的卡；
 * 真实签审产生的卡一律不动。修复前后哈希写入 _work/history_hash_repair.json。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const env = {};
for (const line of fs.readFileSync(path.join(root, 'web/.env.local'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].trim();
}
const H = {
  apikey: env.SUPABASE_SERVICE_ROLE_KEY,
  Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
  'Content-Type': 'application/json',
};
async function rest(p, init = {}) {
  const res = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/${p}`, {
    ...init,
    headers: { ...H, ...(init.headers ?? {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${p} → ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

const seeded = await rest('drawings?select=id,drawing_no&uploaded_by=eq.seed-history');
const seededIds = new Set(seeded.map((d) => d.id));
const cards = await rest(
  'process_cards?select=id,card_no,card_version,drawing_id,lock_hash,status&lock_hash=not.is.null'
);
const targets = cards.filter((c) => seededIds.has(c.drawing_id));

const log = [];
for (const card of targets) {
  const steps = await rest(
    'process_steps?select=seq,step_no,step_name,step_content,equipment,fixture,tool,gauge,' +
      'spindle_rpm,feed_rate,cut_depth,cooling,unit_time_min,setup_time_min,' +
      'inspection_item,inspection_method,first_article,patrol_freq,operator' +
      `&card_id=eq.${card.id}&order=seq`
  );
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
  const computed = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  if (computed === card.lock_hash) {
    console.log(`无需修复：${card.card_no}`);
    continue;
  }
  await rest(`process_cards?id=eq.${card.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ lock_hash: computed }),
  });
  log.push({
    card_no: card.card_no,
    card_version: card.card_version,
    status: card.status,
    old_hash: card.lock_hash,
    new_hash: computed,
    repaired_at: new Date().toISOString(),
  });
  console.log(`已修复：${card.card_no} ${card.lock_hash.slice(0, 8)}… → ${computed.slice(0, 8)}…`);
}

fs.writeFileSync(
  path.join(root, '_work/history_hash_repair.json'),
  JSON.stringify({ scope: "drawings.uploaded_by='seed-history'", repaired: log }, null, 2),
  'utf8'
);
console.log(`\n修复 ${log.length} 张历史卡；明细 _work/history_hash_repair.json`);
