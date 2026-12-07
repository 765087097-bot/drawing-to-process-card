// 查生产库：指定图号的卡状态、工序、规则 ack 理由
import { createClient } from 'file:///C:/Users/bingyu/Documents/trae_projects/AI%20Customer%20Drawing%20Recognition%20and%20Process%20Card%20Draft%20Generation/web/node_modules/@supabase/supabase-js/dist/main/index.js';
import fs from 'node:fs';

const env = Object.fromEntries(
  fs.readFileSync('.env.local', 'utf8').split(/\r?\n/).filter((l) => l.includes('=') && !l.trim().startsWith('#'))
    .map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, '')]; })
);
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);

const codes = process.argv.slice(2);
for (const code of codes) {
  const { data: d } = await db.from('drawings').select('id, drawing_no').eq('drawing_no', code).maybeSingle();
  if (!d) { console.log(code, '图纸不存在'); continue; }
  const { data: c } = await db.from('process_cards').select('id, card_no, status, rule_check').eq('drawing_id', d.id).order('created_at', { ascending: false }).limit(1).maybeSingle();
  const { data: steps } = await db.from('process_steps').select('step_no, step_name, unit_time_min, step_status, modified_by').eq('card_id', c.id).order('seq');
  console.log(`\n=== ${code} / ${c.card_no} / status=${c.status} ===`);
  for (const s of steps) console.log(`  ${s.step_no} ${s.step_name} 工时=${s.unit_time_min ?? '-'} 状态=${s.step_status} by=${s.modified_by ?? '-'}`);
  const acks = c.rule_check?.acks ?? [];
  console.log(`  规则 ack ${acks.length} 条`);
  for (const a of acks) console.log(`   - ${a.code} actor=${a.actor}\n     理由：${a.reason}`);
  const { data: so } = await db.from('card_signoffs').select('role, action, actor, comment, created_at').eq('card_id', c.id).order('created_at');
  console.log('  签审：' + so.map((x) => `${x.role}:${x.action}(${x.actor})`).join(' → '));
}
const { count } = await db.from('process_steps').select('id', { count: 'exact', head: true }).eq('step_status', 'draft');
console.log('\n全库 draft 工序数（待确认口径）=', count);
