#!/usr/bin/env node
/**
 * 灰字参考值自检：把 production 库的卡跑一遍 card-reference，看
 *   1) 会不会崩（65 张全量）
 *   2) FLG-001 那张算出来的几何与每道参考值是多少（人眼核对用）
 *
 * 用法：node web/scripts/verify-card-reference.mjs [--prod]
 * 退出码：0 无异常；1 有卡抛错
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { referenceForSteps, parseGeometry, CUT_45, CUT_BY_MATERIAL, resolveCutMaterial } from '../lib/process/card-reference.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(here, '..');

// 0) 代码里的切削参数表必须与 JSON 参数表下限一致，防止两处漂移（45# + 三种新材）
const compare = (label, codeParams, jsonOps) => {
  let bad = 0;
  for (const [op, p] of Object.entries(codeParams)) {
    const src = jsonOps[op];
    if (!src) {
      bad++;
      console.error(`偏差：${label} JSON 里没有「${op}」`);
      continue;
    }
    for (const k of ['ap', 'f', 'vc']) {
      if (p[k] === undefined) continue;
      const want = Array.isArray(src[k]) ? src[k][0] : src[k];
      if (want !== p[k]) {
        bad++;
        console.error(`偏差：${label}「${op}」${k} 代码 ${p[k]} ≠ JSON ${want}`);
      }
    }
  }
  return bad;
};

const paramJson = JSON.parse(fs.readFileSync(path.join(WEB, 'data', '工时参数_45钢_v1.json'), 'utf8'));
let drift = compare('45#', CUT_45, paramJson.materials['45#钢'].operations);
for (const [key, g] of Object.entries(CUT_BY_MATERIAL)) {
  const f = path.join(WEB, 'data', `工时参数_${key}_v1.json`);
  if (!fs.existsSync(f)) {
    drift++;
    console.error(`偏差：缺参数表 ${f}`);
    continue;
  }
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  drift += compare(key, g.params, j.operations);
  // 去毛刺系数也要对得上
  if (j.operations?.['去毛刺']?.coef !== g.deburrCoef) {
    drift++;
    console.error(`偏差：${key} 去毛刺系数 代码 ${g.deburrCoef} ≠ JSON ${j.operations?.['去毛刺']?.coef}`);
  }
}
console.log(drift === 0 ? 'OK   四套切削参数表与 JSON 下限一致' : `偏差 ${drift} 处`);

// 0b) 材料识别自测：四个正式牌号必须命中，未知材料走 45# 试算且标不可用
const matCases = [
  ['45#钢', '45#钢'],
  ['40Cr', '40Cr'],
  ['304', '304'],
  ['06Cr19Ni10', '304'],
  ['6061-T6', '6061'],
  ['6061 铝', '6061'],
  ['Q235', '未知'],
];
let matBad = 0;
for (const [text, want] of matCases) {
  const got = resolveCutMaterial(text).key;
  if (got !== want) {
    matBad++;
    console.error(`材料识别偏差：「${text}」→ ${got}，应为 ${want}`);
  }
}
console.log(matBad === 0 ? 'OK   材料识别 7 例全部正确' : `材料识别偏差 ${matBad} 处`);
drift += matBad;

const env = {};
for (const line of fs.readFileSync(path.join(WEB, '.env.local'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
  if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
}
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
const get = async (p) => {
  const res = await fetch(`${url}/rest/v1/${p}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'User-Agent': 'curl/8.5.0' },
  });
  if (!res.ok) throw new Error(`${p} → ${res.status} ${await res.text()}`);
  return res.json();
};

// PostgREST 单次最多返回 1000 行（db-max-rows），必须分页，否则后面的卡会「字段为空」被误判成缺参数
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

const cards = await getAll('process_cards?select=id,card_no,drawing_id&order=card_no');
const steps = await getAll('process_steps?select=id,card_id,step_no,step_name,unit_time_min,spindle_rpm,feed_rate,cut_depth&order=step_no');
const fields = await getAll('drawing_fields?select=drawing_id,field_key,field_value,value_num,unit,review_status&order=field_key');

const stepsBy = new Map();
for (const s of steps) stepsBy.set(s.card_id, [...(stepsBy.get(s.card_id) ?? []), s]);
const fieldsBy = new Map();
for (const f of fields) fieldsBy.set(f.drawing_id, [...(fieldsBy.get(f.drawing_id) ?? []), f]);

let crashed = 0;
const stat = { computed: 0, missing: 0 };

for (const c of cards) {
  try {
    const r = referenceForSteps(stepsBy.get(c.id) ?? [], fieldsBy.get(c.drawing_id) ?? []);
    for (const v of Object.values(r.byStep)) v.min === null ? stat.missing++ : stat.computed++;
    if (c.card_no === '2340-0039') {
      console.log(`\n=== ${c.card_no}（FLG-001）几何 ===`);
      console.log(JSON.stringify(r.geo));
      console.log('\n步骤 | 卡上单件 | 参考值 | 说明');
      for (const s of (stepsBy.get(c.id) ?? []).sort((a, b) => a.step_no.localeCompare(b.step_no))) {
        const it = r.byStep[s.id];
        console.log(
          `${s.step_no} ${s.step_name} | ${s.unit_time_min ?? '—'} | ${it?.min ?? 'null'} | ${it?.note ?? ''}`
        );
      }
    }
  } catch (e) {
    crashed++;
    console.error(`崩溃：${c.card_no} → ${e.message}`);
  }
}

console.log(`\n全量 ${cards.length} 张卡：抛错 ${crashed} 张；出值的工序 ${stat.computed} 道，返 null 的 ${stat.missing} 道`);
if (crashed > 0 || drift > 0) {
  console.error('失败：有卡抛错或参数表漂移');
  process.exit(1);
}
console.log('通过：所有卡都能算（算不了的按缺参数返回 null）');
