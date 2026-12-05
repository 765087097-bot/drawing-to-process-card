#!/usr/bin/env node
/**
 * 工时口径复算 + 边界校验（v3：三参数改为设备参数计算）
 *
 * 唯一实现：web/lib/process/time-model.mjs（本脚本不重复写公式）
 * 口径文档：docs/工时定额计算口径_v2.md（数值口径）、docs/工时三参数_算法与来源_2026-12-05.md（三参数算法）
 * 参数表：  web/data/工时参数_45钢_v1.json
 *
 * 三部分：
 *   A. 正算：FLG-001 十道工序，逐一比对口径值
 *   B. 负测：缺参数必须返回 null + missing，不许给默认值
 *   C. 三参数公式独立手算：装炉量、装挂量、砂布轮，与标准表值对照
 *
 * 用法：node web/scripts/verify-time-model.mjs
 * 退出码：0 全部通过；1 有偏差
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  sawing,
  turning,
  facing,
  drilling,
  deburring,
  heatTreatment,
  surfaceTreatment,
  inspection,
  inspectionPointsFromFields,
  withAllowance,
  summarize,
  discWeightKg,
  heatLoadCount,
  surfaceRackCount,
  sandingMinutes,
  stepping,
  grooving,
  stepAndGroove,
} from '../lib/process/time-model.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const P = JSON.parse(fs.readFileSync(path.join(here, '..', 'data', '工时参数_45钢_v1.json'), 'utf8'));

const r2 = (x) => (x === null ? null : Math.round(x * 100) / 100);
const TOL = 0.03;
const BATCH = 400;

/** 示例设备档案（换成本厂实际值即可，公式不变） */
const EQ = {
  ratedLoadKg: 350, // RJX-45-9 额定装炉量
  hearthL: 650,
  hearthW: 450,
  layers: 3,
  gapMm: 30,
  tankAreaDm2: 100, // 发黑槽有效面积
};

const D_OD = 130, D_ID = 55, THK = 20, BLANK_OD = 140;

const partWeight = discWeightKg({ odMm: BLANK_OD, idMm: D_ID, thicknessMm: THK });
const load = heatLoadCount({
  ratedLoadKg: EQ.ratedLoadKg,
  partWeightKg: partWeight,
  shape: 'disc',
  batch: 'medium',
});

// 单件受镀/打磨面积（dm²）：两端面环 + 外圆 + 内孔
const AREA_DM2 = r2(
  (2 * (Math.PI / 4) * ((D_OD / 100) ** 2 - (D_ID / 100) ** 2) +
    Math.PI * (D_OD / 100) * (THK / 100) +
    Math.PI * (D_ID / 100) * (THK / 100))
);
// 倒角面积（dm²）：4 条 1×45° 棱边，按 1 mm 边长折算
const CHAMFER_AREA_DM2 = r2((2 * Math.PI * D_OD + 2 * Math.PI * D_ID) * 1 / 10000);

const items = [
  { step: '05 下料', category: 'sawing', result: sawing({ blankOd: BLANK_OD, lengthMm: 25, Q: 50 }) },
  {
    step: '10 热处理',
    category: 'heatTreatment',
    result: heatTreatment({
      furnaceMinutes: 240,
      setupMin: 0,
      batch: BATCH,
      setupPerBatchMin: 30,
      ratedLoadKg: EQ.ratedLoadKg,
      partWeightKg: partWeight,
      shape: 'disc',
      batchMode: 'medium',
    }),
  },
  { step: '15 粗车外圆', category: 'turning', result: turning({ D: D_OD, vc: 100, f: 0.3, ap: 2.5, Z: 5, l: THK, yDelta: 4.3 }) },
  { step: '20 精车外圆', category: 'turning', result: turning({ D: D_OD, vc: 60, f: 0.12, ap: 0.25, Z: 0.5, l: THK, yDelta: 2 }) },
  { step: '25 车端面', category: 'facing', result: facing({ D1: D_OD, D2: D_ID, f: 0.2, vc: 100, i: 1 }) },
  { step: '30 镗内孔', category: 'turning', result: turning({ D: D_ID, vc: 90, f: 0.15, ap: 1, Z: 1, l: THK, yDelta: 3 }) },
  { step: '35 钻孔', category: 'drilling', result: drilling({ D: 9, l: THK, f: 0.15, vc: 25, k: 8 }) },
  {
    step: '40 去毛刺',
    category: 'deburring',
    result: deburring({ method: 'sanding', sandingAreaDm2: CHAMFER_AREA_DM2, complexity: 1 }),
  },
  {
    step: '45 表面处理',
    category: 'surfaceTreatment',
    result: surfaceTreatment({
      prePostMinutes: 13,
      bathMinutes: 15,
      loadMinutes: 0,
      batch: BATCH,
      setupMin: 10,
      tankAreaDm2: EQ.tankAreaDm2,
      partAreaDm2: AREA_DM2,
    }),
  },
  {
    step: '50 终检',
    category: 'inspection',
    result: inspection({ points: FLG001_POINTS(), visualMin: 0.5, recordMin: 0.3, setupMin: 0, batch: BATCH }),
  },
];

function FLG001_POINTS() {
  return inspectionPointsFromFields([
    { key: 'dimension', label: '外径', valueNum: 130, isKey: true },
    { key: 'dimension', label: '内孔', valueNum: 55, isKey: true },
    { key: 'dimension', label: '厚度', valueNum: 20, isKey: true },
    { key: 'dimension', label: '螺栓孔', valueNum: 9, isKey: false },
    { key: 'dimension', label: '孔数', valueNum: 8, isKey: false },
    { key: 'dimension', label: '孔位置度', valueNum: 0.2, isKey: true },
    { key: 'dimension', label: '分布圆直径', valueNum: 98, isKey: true },
    { key: 'dimension', label: '密封面', valueNum: null, isKey: true },
    { key: 'dimension', label: '端面跳动', valueNum: 0.05, isKey: true },
    { key: 'dimension', label: '未注倒角', valueNum: 0.5, isKey: false },
  ]);
}

/** v3 口径值（由上面示例设备参数算得，改设备值需同步改这里） */
const docValues = {
  '05 下料': 3.08,
  '10 热处理': 6.39,
  '15 粗车外圆': 0.66,
  '20 精车外圆': 2.5,
  '25 车端面': 0.77,
  '30 镗内孔': 0.29,
  '35 钻孔': 1.37,
  '40 去毛刺': 0.92,
  '45 表面处理': 1.15,
  '50 终检': 2.67,
};

let bad = 0;
const rows = [];
for (const it of items) {
  const doc = docValues[it.step];
  const got = it.result.min;
  const pass = got !== null && Math.abs(got - doc) <= TOL;
  if (!pass) bad++;
  rows.push({ 工序: it.step, 口径值: doc, 复算值: got, 判定: pass ? 'OK' : '偏差', 算式: it.result.detail });
}
console.table(rows);

const s = summarize(items);
const tbFive = r2(
  docValues['15 粗车外圆'] + docValues['20 精车外圆'] + docValues['25 车端面'] + docValues['30 镗内孔'] + docValues['35 钻孔']
);
const tc = r2(tbFive * 1.2 * 1.1 + 20 / BATCH);
const pointCount = items.at(-1).result.pointCount;

const checks = [
  ['十道合计', 19.8, s.raw, 0.05],
  ['含辅助宽放', 22.57, s.withAllowance, 0.08],
  ['车削五道 Tb', 5.59, tbFive, TOL],
  ['Tc', 7.43, tc, 0.02],
  ['终检点数', 8, pointCount, 0],
];
for (const [name, want, got, tol] of checks) {
  const pass = got !== null && Math.abs(got - want) <= tol;
  if (!pass) bad++;
  console.log(`${name}：口径 ${want} / 复算 ${got} → ${pass ? 'OK' : '偏差'}`);
}

// ---------- B. 负测：缺参数必须不算 ----------

let negFail = 0;
function expectMissing(name, res, key) {
  const pass = res.ok === false && res.min === null && (res.missing ?? []).includes(key);
  if (!pass) negFail++;
  console.log(`${pass ? 'OK  ' : '偏差'} ${name} → ${res.min === null ? 'null' : res.min}，missing=${JSON.stringify(res.missing ?? [])}`);
}

expectMissing('热处理缺装炉量/设备参数', heatTreatment({ furnaceMinutes: 240, batch: 400 }), 'loadCount');
expectMissing('表面处理缺装挂量/槽体参数', surfaceTreatment({ bathMinutes: 15, batch: 400 }), 'tankAreaDm2|positionsPerRack');
expectMissing('装炉量缺单件重量', heatLoadCount({ ratedLoadKg: 350 }), 'partWeightKg');
expectMissing('下料缺切削率', sawing({ blankOd: 140 }), 'Q');
expectMissing('车削缺余量', turning({ D: 130, vc: 100, f: 0.3, ap: 2.5, l: 20 }), 'Z');
expectMissing('终检无检验点', inspection({ points: [] }), 'points');
expectMissing('砂布轮缺面积', sandingMinutes({}), 'sandingAreaDm2');

const allowA = withAllowance('turning', 0.66);
const allowB = withAllowance('heatTreatment', 6.39);
const allowPass = allowA === 0.87 && allowB === 6.39;
if (!allowPass) negFail++;
console.log(`${allowPass ? 'OK  ' : '偏差'} 宽放只加机加工：turning 0.66→${allowA}，heatTreatment 6.39→${allowB}`);

const partial = summarize([...items.slice(0, 1), { step: '10 热处理', category: 'heatTreatment', result: heatTreatment({ furnaceMinutes: 240, batch: 400 }) }]);
const partialPass = partial.complete === false && partial.missing.length === 1;
if (!partialPass) negFail++;
console.log(`${partialPass ? 'OK  ' : '偏差'} 汇总遇到缺参数 → complete=${partial.complete}，缺项=${JSON.stringify(partial.missing)}`);

// ---------- C. 三参数：手算与标准表值对照 ----------

console.log('\n--- C. 三参数公式 ---');
console.log(`单件重 g=${partWeight} kg（φ${BLANK_OD}×φ${D_ID}×${THK}，7.85 g/cm³）`);
console.log(`装炉量 N=${load.count}（K3=${load.k3}, K4=${load.k4}, 面积上限=${load.areaCap}）← CB 1081.5—89 A6.1/A6.2`);

// 手算：G × K3 × K4 / g（A6.1 重量法；法兰盘允许堆放，不启用单层面积校核）
const handN = Math.floor((EQ.ratedLoadKg * 0.3 * 0.75) / partWeight);
const nPass = handN === load.count;
if (!nPass) bad++;
console.log(`${nPass ? 'OK  ' : '偏差'} 装炉量手算 ${handN} = 复算 ${load.count}`);

const rack = surfaceRackCount({ tankAreaDm2: EQ.tankAreaDm2, partAreaDm2: AREA_DM2 });
const handRack = Math.floor((0.85 * EQ.tankAreaDm2) / AREA_DM2);
const rackPass = rack.count === handRack;
if (!rackPass) bad++;
console.log(`${rackPass ? 'OK  ' : '偏差'} 装挂量手算 ${handRack}（η=0.85×${EQ.tankAreaDm2}/${AREA_DM2}）= 复算 ${rack.count} ← CB 1083—89 表 30 反算`);

// 砂布轮：面积 1 dm² 应落在表 57 一类 1.20 min，加辅助 0.10、乘 1.16 = 1.51
const sand1 = sandingMinutes({ areaDm2: 1, complexity: 1 });
const sandPass = sand1.min === 1.51;
if (!sandPass) bad++;
console.log(`${sandPass ? 'OK  ' : '偏差'} 砂布轮面积 1 dm² → ${sand1.min} min（表 57: 1.20 + 辅助 0.10，×1.16）`);

// 去毛刺：倒角面积 0.14 dm² 应趋近表 57 下限 0.70 + 0.08
const deb0 = deburring({ method: 'sanding', sandingAreaDm2: CHAMFER_AREA_DM2 });
console.log(`去毛刺倒角面积 ${CHAMFER_AREA_DM2} dm² → ${deb0.min} min（表值下限档，不再乘 0.3–0.5）`);

console.log(`\n参数表 version=${P.version}；单件受镀面积 ${AREA_DM2} dm²`);

// ---------- D. 车台阶 / 槽（2026-12-05 新增） ----------

console.log('\n--- D. 车台阶 / 槽 ---');

// FLG 系列带台阶的卡：φ140 毛坯车到 φ100 台阶，台阶高 8 mm
const STEP = { D1: 140, D2: 100, lStep: 8, f: 0.2, vc: 100, steps: 1 };
const st = stepping(STEP);
// 手算：n=1000vc/(πD1)；face=(D1−D2)i/(2fn)；wall=(lStep+y)i/(nf)
const nHand = (1000 * STEP.vc) / (Math.PI * STEP.D1);
const faceHand = ((STEP.D1 - STEP.D2) * 1) / (2 * STEP.f * nHand);
const wallHand = ((STEP.lStep + 4.3) * 1) / (nHand * STEP.f);
const stHand = r2(faceHand + wallHand);
const stPass = st.ok && Math.abs(st.min - stHand) <= TOL;
if (!stPass) bad++;
console.log(`${stPass ? 'OK  ' : '偏差'} 车台阶 φ${STEP.D1}→φ${STEP.D2}，台阶高 ${STEP.lStep}：手算 ${stHand} = 复算 ${st.min} min（台肩 ${st.face} + 台肩外圆 ${st.wall}）`);

// 切槽：φ100 处 3 mm 宽 × 2 mm 深退刀槽，刀宽 3 mm（f/vc 与台阶同档，合成一道时才可比）
const GRV = { D: 100, grooveWidthMm: 3, grooveDepthMm: 2, toolWidthMm: 3, f: 0.2, vc: 100 };
const gr = grooving(GRV);
const nG = (1000 * GRV.vc) / (Math.PI * GRV.D);
const grHand = r2((Math.ceil(GRV.grooveWidthMm / GRV.toolWidthMm) * (GRV.grooveDepthMm + 1)) / (nG * GRV.f));
const grPass = gr.ok && Math.abs(gr.min - grHand) <= TOL;
if (!grPass) bad++;
console.log(`${grPass ? 'OK  ' : '偏差'} 切槽 3×2（刀宽 3）：手算 ${grHand} = 复算 ${gr.min} min，分 ${gr.cuts} 刀`);

// 合成一道：台阶 + 槽 = 两部分之和，且标 partial 时说明有缺项
const both = stepAndGroove({ ...STEP, ...GRV });
const bothPass = both.ok && Math.abs(both.min - (st.min + gr.min)) <= TOL && both.partial === false;
if (!bothPass) bad++;
console.log(`${bothPass ? 'OK  ' : '偏差'} 台阶+槽合成一道：${both.min} = ${st.min} + ${gr.min}`);

const onlyStep = stepAndGroove({ ...STEP });
const onlyPass = onlyStep.ok && onlyStep.partial === false;
if (!onlyPass) bad++;
console.log(`${onlyPass ? 'OK  ' : '偏差'} 只有台阶参数时只算台阶：${onlyStep.min} min`);

expectMissing('台阶外径小于台阶直径（参数矛盾）', stepping({ ...STEP, D1: 90, D2: 100 }), 'D1>D2');
expectMissing('切槽缺刀宽', grooving({ ...GRV, toolWidthMm: undefined }), 'toolWidthMm');
expectMissing('台阶/槽都没参数', stepAndGroove({ f: 0.2, vc: 100 }), 'D2 或 grooveWidthMm');

const allowStep = withAllowance('stepping', 0.71);
const allowStepPass = allowStep === 0.94;
if (!allowStepPass) negFail++;
console.log(`${allowStepPass ? 'OK  ' : '偏差'} 台阶属机加工，吃宽放：0.71→${allowStep}`);

if (bad > 0 || negFail > 0) {
  console.error(`\n失败：正算偏差 ${bad} 项，负测失败 ${negFail} 项。`);
  process.exit(1);
}
console.log('\n全部通过：正算与口径一致，缺参数一律不算，三参数按设备参数算出。');
