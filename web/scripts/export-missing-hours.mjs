#!/usr/bin/env node
/**
 * 真人签审批次「缺工时清单」导出：把 30 张新批次里 unit_time_min 为空的工序逐条列出，
 * 附上页面同源的灰字参考值（card-reference 算出来的），给工艺员照着填。
 *
 * 为什么单独出：卡片页要看一张点一张，签审前需要一张纸/一个表，能按卡号顺序把
 * 缺的工时一次填完；否则 30 张要来回翻 30 次页面。
 *
 * 用法：node web/scripts/export-missing-hours.mjs [--prod] [--out <path>]
 * 输出：CSV（UTF-8 带 BOM，Excel 直接打开不乱码）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { referenceForSteps } from '../lib/process/card-reference.mjs';
import { resolveEquipment } from '../lib/process/equipment.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(here, '..');
const args = process.argv.slice(2);
const isProd = args.includes('--prod');
const outArg = args.indexOf('--out');

const envFile = isProd ? '.env.local' : '.env.development.local';
const env = {};
for (const line of fs.readFileSync(path.join(WEB, envFile), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
  if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
}
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;

const getAll = async (p) => {
  const page = 1000;
  const out = [];
  for (let from = 0; ; from += page) {
    const res = await fetch(`${url}/rest/v1/${p}`, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'User-Agent': 'curl/8.5.0',
        Range: `${from}-${from + page - 1}`,
        'Range-Unit': 'items',
      },
    });
    if (!res.ok) throw new Error(`${p} → ${res.status} ${await res.text()}`);
    const rows = await res.json();
    out.push(...rows);
    if (rows.length < page) break;
  }
  return out;
};

const cards = await getAll('process_cards?select=id,card_no,status,drawing_id&order=card_no');
const steps = await getAll('process_steps?select=id,card_id,step_no,step_name,unit_time_min&order=step_no');
const fields = await getAll('drawing_fields?select=drawing_id,field_key,field_value,value_num,corrected_value&order=field_key');

const stepsBy = new Map();
for (const s of steps) stepsBy.set(s.card_id, [...(stepsBy.get(s.card_id) ?? []), s]);
const fieldsBy = new Map();
for (const f of fields) fieldsBy.set(f.drawing_id, [...(fieldsBy.get(f.drawing_id) ?? []), f]);

// 设备台账若已填，参考值会自动带上炉批/槽批；未填则显示缺参数（这正是要工艺员知道的事）
let equipment = null;
try {
  equipment = resolveEquipment(JSON.parse(fs.readFileSync(path.join(WEB, 'data', '设备台账.json'), 'utf8')));
} catch {
  equipment = null;
}

const esc = (v) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const rows = [['卡号', '图号', '材料', '批量', '工序号', '工序名称', '参考下限_min', '参考依据/缺什么', '工艺员填写_min', '备注']];
let cardsTouched = 0;
let stepRows = 0;

for (const c of cards) {
  const st = (stepsBy.get(c.id) ?? []).sort((a, b) => String(a.step_no).localeCompare(String(b.step_no)));
  const fl = fieldsBy.get(c.drawing_id) ?? [];
  const ref = referenceForSteps(st, fl, equipment);
  const drawingNo = String(fl.find((f) => f.field_key === 'drawing_no')?.field_value ?? '').trim();
  const missing = st.filter((s) => s.unit_time_min === null || s.unit_time_min === undefined);
  if (missing.length === 0) continue;
  cardsTouched++;
  for (const s of missing) {
    const it = ref.byStep[s.id];
    stepRows++;
    rows.push([
      c.card_no,
      drawingNo,
      ref.geo.material ?? '',
      ref.geo.quantity ?? '',
      s.step_no,
      s.step_name,
      it?.min ?? '',
      it?.min === null || it?.min === undefined ? `缺参数：${String(it?.note ?? '').replace(/^缺参数：/, '')}` : `${it.label}；${it.note}`,
      '',
      c.status,
    ]);
  }
}

const csv = '\ufeff' + rows.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
const out = outArg > -1 ? args[outArg + 1] : path.join(WEB, 'data', '真人批次_缺工时清单.csv');
fs.writeFileSync(out, csv, 'utf8');
console.log(`卡 ${cardsTouched} 张 / 缺工时 ${stepRows} 道 → ${out}`);
console.log(`参考值可算 ${rows.slice(1).filter((r) => r[6] !== '').length} 道，返 null（缺参数）${rows.slice(1).filter((r) => r[6] === '').length} 道`);
