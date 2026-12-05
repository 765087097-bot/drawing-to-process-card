/**
 * 工时参考值计算（口径唯一的可执行实现）
 *
 * 口径文档：docs/工时定额计算口径_v2.md
 * 参数表：  web/data/工时参数_45钢_v1.json
 * 复算校验：web/scripts/verify-time-model.mjs
 *
 * 三条设计原则，改动前先读：
 *   1. 只算「下限与结构」，不算定额；返回值一律不写 unit_time_min。
 *   2. 缺参数就返回 null + missing，绝不给默认值兜底（默认值等于编数）。
 *   3. 宽放只加在纯机械作业上；炉槽分摊与检验本身已含，不再乘。
 *
 * 纯函数、无 IO，可在 Node 脚本与 Next 服务端共用。
 */

/** 宽放规则：×1.32 = 辅助时间 20% + 宽放 10% */
export const ALLOWANCE = {
  factor: 1.32,
  appliesTo: ['sawing', 'turning', 'facing', 'drilling', 'stepping'],
  notApplied: ['deburring', 'heatTreatment', 'surfaceTreatment', 'inspection'],
  reason: {
    deburring: '钳工定额表值已含 16.5% 布休',
    heatTreatment: '炉批分摊，布休与准结已在准结值里',
    surfaceTreatment: '槽批分摊，同上',
    inspection: '检验时间已含记录与判定',
  },
};

/** 单次测量辅助时间（min），来源 DZ/T 0101.5—1994 表4 */
export const GAUGE_MINUTES = {
  塞规: [0.1, 0.12],
  钢尺: [0.13, 0.2],
  卷尺: [0.15, 0.25],
  螺纹塞规: [0.15, 0.15],
  深度尺: [0.1, 0.1],
  千分尺: [0.3, 0.3],
  角尺: [0.15, 0.15],
  高度尺: [0.2, 0.3],
  游标卡尺: [0.3, 0.6],
};

/**
 * 检验项 → 量具与单次时间。
 * 顺序即优先级，"孔数"必须排在"螺栓孔"之前，否则会被螺栓孔规则吞掉。
 */
const GAUGE_RULES = [
  { match: /端面跳动|圆跳动|全跳动/, gauge: '高度尺', minutes: 0.3, note: '百分表未单列，按高度尺档取，偏保守' },
  { match: /位置度|垂直度|同轴度|对称度/, gauge: '高度尺', minutes: 0.3 },
  { match: /分布圆|节圆|中心距/, gauge: '游标卡尺', minutes: 0.3 },
  { match: /孔数|个数/, gauge: '目视清点', minutes: 0.05 },
  { match: /螺栓孔|螺孔|沉孔|通孔/, gauge: '塞规(抽 2 孔)', minutes: 0.2 },
  { match: /内孔|孔径|内径/, gauge: '塞规', minutes: 0.12 },
  { match: /外径|外圆|直径/, gauge: '游标卡尺', minutes: 0.3 },
  { match: /厚度|总长|长度|宽度/, gauge: '千分尺', minutes: 0.3 },
];

/** 孔系特征：不进关键尺寸也要检，因为要确认孔数与孔位 */
const HOLE_SERIES = /螺栓孔|螺孔|孔数|沉孔|通孔|孔位置/;

const r = (x) => (x === null || x === undefined ? null : Math.round(x * 100) / 100);

function ok(value, detail, extra = {}) {
  return { ok: true, min: r(value), max: null, missing: [], detail, ...extra };
}

function need(value, fields) {
  const missing = fields.filter((f) => value[f.key] === null || value[f.key] === undefined || value[f.key] === '');
  return missing.map((f) => f.key);
}

function missingResult(missing, reason) {
  return { ok: false, min: null, max: null, missing, detail: reason };
}

// ---------------- 设备/工装参数 → 装载量（算出来的，不是问出来的） ----------------
//
// 这三样以前是"假定值"：装炉 400 件、装挂 25 件、砂布轮系数 0.3–0.5。
// 现在全部改成用「设备档案 + 零件几何」算，依据见 docs/工时三参数_算法与来源_2026-12-05.md。
// 需要人给的只有设备铭牌与工装图纸上的数（炉子额定装炉量、炉膛尺寸、槽体面积、挂具挂位），
// 这些是档案数据，不是测时数据——所以不需要"让工艺员实测"，只需要把设备台账补全。

/**
 * CB 1081.5—89 表 A6：中温（箱式）电阻炉炉膛利用系数 K3。
 * 原表按单件重量分档、按零件形状给区间，这里取区间中值，保留区间备查。
 */
const K3_TABLE = [
  { upTo: 0.5, simple: [0.15, 0.2], disc: [0.15, 0.2], complex: [0.15, 0.15] },
  { upTo: 1, simple: [0.2, 0.25], disc: [0.2, 0.25], complex: [0.2, 0.2] },
  { upTo: 6, simple: [0.25, 0.4], disc: [0.25, 0.35], complex: [0.25, 0.3] },
  { upTo: 15, simple: [0.4, 0.5], disc: [0.35, 0.45], complex: [0.35, 0.4] },
  { upTo: 25, simple: [0.5, 0.55], disc: [0.45, 0.5], complex: [0.4, 0.45] },
  { upTo: 35, simple: [0.55, 0.6], disc: [0.5, 0.55], complex: [0.45, 0.5] },
  { upTo: 60, simple: [0.6, 0.65], disc: [0.55, 0.6], complex: [0.5, 0.55] },
  { upTo: 120, simple: [0.65, 0.85], disc: [0.6, 0.8], complex: [0.55, 0.65] },
  { upTo: Infinity, simple: [0.85, 0.9], disc: [0.8, 0.85], complex: [0.65, 0.75] },
];

/** 批量修正系数 K4：同一张表 A6，小件与大件分档 */
function k4For(partWeightKg, batch = 'medium') {
  const small = partWeightKg < 25;
  const map = {
    large: 0.9, // 大批量
    medium: small ? 0.75 : 0.8,
    small: small ? 0.6 : 0.65,
    sporadic: small ? 0.5 : 0.6,
  };
  return map[batch] ?? null;
}

/** 环形盘件单重（kg），钢密度 7.85 g/cm³ */
export function discWeightKg({ odMm, idMm = 0, thicknessMm, density = 7.85 }) {
  if (!odMm || !thicknessMm) return null;
  const v = (Math.PI / 4) * (odMm ** 2 - idMm ** 2) * thicknessMm; // mm³
  return r((v / 1000) * density / 1000);
}

/**
 * 装炉量：N = ⌊G · K3 · K4 / g⌋（CB 1081.5—89 附录 A6.1 式 A1）
 * 另给面积校核：N ≤ ⌊L/(e+C)⌋ · ⌊B/(b+C)⌋（同附录 A6.2 式 A2），只放一层时用。
 * G 取炉子铭牌的最大装炉量；缺 G 或 g → 不算。
 */
export function heatLoadCount(p) {
  const miss = need(p, [{ key: 'ratedLoadKg' }, { key: 'partWeightKg' }]);
  if (miss.length) return missingResult(miss, '缺炉子额定装炉量或单件重量，装炉量算不出来');
  const shape = p.shape ?? 'disc';
  const row = K3_TABLE.find((x) => p.partWeightKg <= x.upTo) ?? K3_TABLE[K3_TABLE.length - 1];
  const k3 = p.k3 ?? (row[shape][0] + row[shape][1]) / 2;
  const k4 = p.k4 ?? k4For(p.partWeightKg, p.batch ?? 'medium');
  if (k4 === null) return missingResult(['batch'], '批量档位只接受 large/medium/small/sporadic');
  let n = Math.floor((p.ratedLoadKg * k3 * k4) / p.partWeightKg);

  // 面积法只在"只许放一层/指定层数"时启用（标准 A6.2 的适用条件：易变形、只许单层）
  let areaCap = null;
  if (p.layers && p.hearthL && p.hearthW && p.footprintL && p.footprintW) {
    const gap = p.gapMm ?? 30;
    areaCap =
      Math.floor(p.hearthL / (p.footprintL + gap)) *
      Math.floor(p.hearthW / (p.footprintW + gap)) *
      p.layers;
    n = Math.min(n, areaCap);
  }
  return ok(n, `G=${p.ratedLoadKg}kg × K3=${k3.toFixed(2)} × K4=${k4.toFixed(2)} / g=${p.partWeightKg}kg`, {
    count: n,
    k3: r(k3),
    k4: r(k4),
    areaCap,
    source: 'CB 1081.5—89 附录 A6.1 / 表 A6',
  });
}

/**
 * 装挂量：面积上限 + 挂具上限，取小
 *   面积上限 N ≤ ⌊η · A槽 / A件⌋ —— η 由 CB 1083—89 表 30 反算（0.83–0.96，取 0.85）
 *   挂具上限 N = 挂位/挂 × 挂数/槽 —— 由挂具图纸与槽体尺寸给出（江苏宏力：S=1.05·S1·N1·N2）
 * 两个上限都没有 → 不算。
 */
export function surfaceRackCount(p) {
  const areaCap =
    p.tankAreaDm2 && p.partAreaDm2 ? Math.floor(((p.eta ?? 0.85) * p.tankAreaDm2) / p.partAreaDm2) : null;
  const rackCap =
    p.positionsPerRack && p.racksPerTank ? Math.floor(p.positionsPerRack * p.racksPerTank) : null;
  if (areaCap === null && rackCap === null) {
    return missingResult(['tankAreaDm2|positionsPerRack'], '缺槽体有效面积或挂具挂位，装挂量算不出来');
  }
  const n = Math.min(...[areaCap, rackCap].filter((x) => x !== null));
  return ok(n, `面积上限 ${areaCap ?? '—'} / 挂具上限 ${rackCap ?? '—'}，取小`, {
    count: n,
    areaCap,
    rackCap,
    eta: p.eta ?? 0.85,
    source: 'CB 1083—89 表 30 反算 η；S=1.05·S1·N1·N2',
  });
}

/**
 * 砂布轮/机械磨光：TD = (TJ + TF)(1 + 16%)（CB 1083—89 §7.3 式 3）
 * TJ 查表 57（钢铁件磨光，按面积 dm² 与复杂程度，单位 min），中间线性插值；
 * TF 查表 56（磨光辅助：≤0.2→0.08、≤1→0.1、≤5→0.3、≤10→0.5、≤20→1、>20→2）。
 * 这样就不需要"砂布轮修正系数"这种没有出处的乘数。
 */
const GRINDING_TABLE = [
  [0.1, [0.7, 0.85, 1.7]],
  [0.2, [0.76, 0.91, 1.78]],
  [0.3, [0.81, 0.97, 1.86]],
  [0.4, [0.87, 1.03, 1.93]],
  [0.5, [0.92, 1.09, 2.01]],
  [0.7, [1.03, 1.22, 2.17]],
  [1, [1.2, 1.4, 2.4]],
  [1.5, [1.4, 1.71, 2.79]],
  [2, [1.76, 2.01, 3.18]],
  [2.5, [2.03, 2.32, 3.57]],
  [6, [3.98, 4.46, 6.29]],
  [10, [6.2, 6.94, 9.4]],
  [13, [7.87, 8.73, 11.73]],
];

function grindingBase(areaDm2, complexity = 1) {
  const idx = Math.min(Math.max(complexity, 1), 3) - 1;
  if (areaDm2 <= GRINDING_TABLE[0][0]) return GRINDING_TABLE[0][1][idx];
  for (let i = 1; i < GRINDING_TABLE.length; i += 1) {
    const [a1, v1] = GRINDING_TABLE[i - 1];
    const [a2, v2] = GRINDING_TABLE[i];
    if (areaDm2 <= a2) {
      const t = (areaDm2 - a1) / (a2 - a1);
      return v1[idx] + (v2[idx] - v1[idx]) * t;
    }
  }
  const [aLast, vLast] = GRINDING_TABLE[GRINDING_TABLE.length - 1];
  const slope = (vLast[idx] - GRINDING_TABLE[GRINDING_TABLE.length - 2][1][idx]) /
    (aLast - GRINDING_TABLE[GRINDING_TABLE.length - 2][0]);
  return vLast[idx] + slope * (areaDm2 - aLast);
}

function grindingAux(areaDm2) {
  if (areaDm2 <= 0.2) return 0.08;
  if (areaDm2 <= 1) return 0.1;
  if (areaDm2 <= 5) return 0.3;
  if (areaDm2 <= 10) return 0.5;
  if (areaDm2 <= 20) return 1;
  return 2;
}

export function sandingMinutes(p) {
  if (!p.areaDm2) return missingResult(['sandingAreaDm2'], '缺打磨面积，砂布轮时间算不出来');
  const tj = grindingBase(p.areaDm2, p.complexity ?? 1);
  const tf = grindingAux(p.areaDm2);
  return ok((tj + tf) * 1.16, `TJ=${tj.toFixed(2)} + TF=${tf} ，×1.16 布休`, {
    tj: r(tj),
    tf,
    source: 'CB 1083—89 §7.3 式(3)、表 56、表 57',
  });
}

// ---------------- A 类：机械作业 ----------------

/** 下料：t = A / Q，A = πD²/4（cm²） */
export function sawing(p) {
  const miss = need(p, [
    { key: 'blankOd' },
    { key: 'Q' },
  ]);
  if (miss.length) return missingResult(miss, '缺毛坯直径或切削率，无法算下料时间');
  const A = (Math.PI * p.blankOd ** 2) / 4 / 100;
  return ok(A / p.Q, `A=${A.toFixed(1)}cm², Q=${p.Q}cm²/min`, { blankLengthMm: p.lengthMm ?? null });
}

/** 车外圆 / 车内孔：tm = (l + y + Δ) * i / (n f)，n = 1000 vc / (π D)，i = Z / ap */
export function turning(p) {
  const miss = need(p, [
    { key: 'D' },
    { key: 'vc' },
    { key: 'f' },
    { key: 'ap' },
    { key: 'Z' },
    { key: 'l' },
  ]);
  if (miss.length) return missingResult(miss, '缺直径/切削速度/进给/切深/余量/长度，无法算车削时间');
  const y = p.yDelta ?? 4.3;
  const n = (1000 * p.vc) / (Math.PI * p.D);
  const i = Math.ceil(p.Z / p.ap);
  const L = p.l + y;
  return ok((L * i) / (n * p.f), `n=${n.toFixed(0)}r/min, L=${L.toFixed(1)}mm, i=${i}`, { n, i, L });
}

/** 车端面：tm = (D1 - D2) * i / (2 f n) */
export function facing(p) {
  const miss = need(p, [
    { key: 'D1' },
    { key: 'D2' },
    { key: 'f' },
    { key: 'vc' },
  ]);
  if (miss.length) return missingResult(miss, '缺端面内外径/进给/切削速度，无法算车端面时间');
  const n = (1000 * p.vc) / (Math.PI * p.D1);
  const i = p.i ?? 1;
  return ok(((p.D1 - p.D2) * i) / (2 * p.f * n), `n=${n.toFixed(0)}r/min, i=${i}`, { n, i });
}

/** 钻孔：tm = (l + 0.3D) * k / (n f) */
export function drilling(p) {
  const miss = need(p, [
    { key: 'D' },
    { key: 'l' },
    { key: 'f' },
    { key: 'vc' },
    { key: 'k' },
  ]);
  if (miss.length) return missingResult(miss, '缺孔径/深度/进给/切削速度/孔数，无法算钻孔时间');
  const n = (1000 * p.vc) / (Math.PI * p.D);
  const L = p.l + 0.3 * p.D;
  return ok((L * p.k) / (n * p.f), `n=${n.toFixed(0)}r/min, L=${L.toFixed(1)}mm, k=${p.k}`, { n, k: p.k });
}

/**
 * 车台阶：台肩端面 + 台阶外圆，按台阶处数（steps）累加。
 *   台肩端面  t_f = (D1 − D2) · i / (2 f n)      —— 与车端面同式，n 取 D1
 *   台阶外圆  t_w = (l_step + y) · i / (n f)      —— 与车外圆同式，缺 l_step 只算端面
 * 公式来源：GB/T 24737.7—2009 切削工时基本式；端面/外圆分式沿用本文件 facing / turning。
 */
export function stepping(p) {
  const miss = need(p, [
    { key: 'D1' },
    { key: 'D2' },
    { key: 'f' },
    { key: 'vc' },
  ]);
  if (miss.length) return missingResult(miss, '缺台肩内外径/进给/切削速度，无法算车台阶时间');
  if (!(p.D1 > p.D2)) return missingResult(['D1>D2'], '台肩外径必须大于台阶直径，参数自相矛盾');
  const n = (1000 * p.vc) / (Math.PI * p.D1);
  const i = p.i ?? 1;
  const y = p.yDelta ?? 4.3;
  const face = ((p.D1 - p.D2) * i) / (2 * p.f * n);
  const wall = p.lStep ? ((p.lStep + y) * i) / (n * p.f) : 0;
  const steps = p.steps ?? 1;
  return ok((face + wall) * steps, `台肩 ${face.toFixed(2)} + 台阶外圆 ${wall.toFixed(2)}（y=${y}），×${steps} 处`, {
    n,
    i,
    face: r(face),
    wall: r(wall),
    steps,
    lStepGiven: p.lStep !== undefined && p.lStep !== null,
  });
}

/**
 * 车槽 / 退刀槽：按刀宽分层径向切入。
 *   t = ⌈b / b刀⌉ · (h + y) / (n f)
 * b 槽宽、b刀 刀头宽、h 槽深、y 切入越程（缺省 1 mm）。
 * 刀宽是刀具参数，必须给；不给就算不了——不许拿"常用 3 mm"当默认值。
 */
export function grooving(p) {
  const miss = need(p, [
    { key: 'D' },
    { key: 'grooveWidthMm' },
    { key: 'grooveDepthMm' },
    { key: 'toolWidthMm' },
    { key: 'f' },
    { key: 'vc' },
  ]);
  if (miss.length) return missingResult(miss, '缺槽径/槽宽/槽深/刀宽/进给/切削速度，无法算切槽时间');
  if (!(p.toolWidthMm > 0)) return missingResult(['toolWidthMm'], '刀宽必须大于 0');
  const n = (1000 * p.vc) / (Math.PI * p.D);
  const cuts = Math.ceil(p.grooveWidthMm / p.toolWidthMm);
  const y = p.yDelta ?? 1;
  const t = (cuts * (p.grooveDepthMm + y)) / (n * p.f);
  return ok(t, `n=${n.toFixed(0)}r/min, 分 ${cuts} 刀 × (${p.grooveDepthMm}+${y})mm`, { n, cuts });
}

/**
 * 车台阶 / 槽（工序卡上合成一道时的入口）。
 * 只算给得出参数的那部分；两部分都缺 → 返回 missing，不给估值。
 */
export function stepAndGroove(p) {
  const done = [];
  const miss = [];
  let stepRes = null;
  let grooveRes = null;

  if (p.D1 !== undefined && p.D1 !== null && p.D2 !== undefined && p.D2 !== null) {
    stepRes = stepping(p);
    if (stepRes.ok) done.push({ kind: '台阶', min: stepRes.min, detail: stepRes.detail });
    else miss.push(...stepRes.missing.map((x) => `台阶:${x}`));
  }

  if (p.grooveWidthMm !== undefined && p.grooveWidthMm !== null) {
    grooveRes = grooving(p);
    if (grooveRes.ok) done.push({ kind: '槽', min: grooveRes.min, detail: grooveRes.detail });
    else miss.push(...grooveRes.missing.map((x) => `槽:${x}`));
  }

  if (done.length === 0) {
    return missingResult(
      miss.length ? miss : ['D2 或 grooveWidthMm'],
      '既没有台阶参数也没有槽参数，无法算这道工序'
    );
  }
  const total = done.reduce((a, b) => a + b.min, 0);
  return ok(total, done.map((d) => `${d.kind}: ${d.detail} = ${d.min} min`).join(' | '), {
    parts: done,
    step: stepRes?.ok ? stepRes.min : null,
    groove: grooveRes?.ok ? grooveRes.min : null,
    partial: miss.length > 0,
    missingParts: miss,
  });
}

/**
 * 去毛刺 / 倒角（钳工）：
 * 表值 t = 0.144 + 0.0113 L（1×45°，20–120 mm 段外推），再乘砂布轮工效修正。
 * factor 未配置时不给单值，只给区间——这是本轮唯一没有文献依据的系数。
 */
export function deburring(p) {
  // 两条工艺路线，二选一，不能相加：
  //   sanding（砂布轮/砂带机，现行做法）→ 面积法，CB 1083—89 表 57
  //   filing （手工锉刀）            → 长度表，DZ 57.5—87 表 8
  if (p.method === 'sanding' || p.sandingAreaDm2) {
    const sand = sandingMinutes({ areaDm2: p.sandingAreaDm2, complexity: p.complexity ?? 1 });
    if (!sand.ok) return sand;
    return ok(sand.min, `砂布轮面积法：${sand.detail}`, {
      sanding: sand.min,
      method: 'sanding',
      source: 'CB 1083—89 §7.3 式(3)、表 56、表 57',
    });
  }

  const edges = Array.isArray(p.edges) ? p.edges : [];
  if (edges.length === 0) return missingResult(['edges'], '缺倒角边长度，无法查表');
  const chamfer = edges.reduce((sum, L) => sum + (0.144 + 0.0113 * Number(L)), 0);
  return ok(chamfer, `手工锉：Σ(0.144+0.0113L)=${chamfer.toFixed(2)} min`, {
    chamfer: r(chamfer),
    method: 'filing',
    source: 'DZ 57.5—87 表 8',
    note: '长度超 120 mm 属线性外推，圆盘件建议改走 sanding 面积法',
  });
}

// ---------------- B/D 类：炉槽批作业 ----------------

/**
 * 热处理：TD = (TJ + Te) / N + TF
 * N（装炉量）缺 → 不算。TD 的单位是 min/件，对外协没有物理意义，交期按周期核。
 */
export function heatTreatment(p) {
  let loadCount = p.loadCount;
  let derived = null;
  if ((loadCount === null || loadCount === undefined) && p.ratedLoadKg && p.partWeightKg) {
    const n = heatLoadCount({
      ratedLoadKg: p.ratedLoadKg,
      partWeightKg: p.partWeightKg,
      shape: p.shape ?? 'disc',
      batch: p.batchMode ?? 'medium',
      hearthL: p.hearthL,
      hearthW: p.hearthW,
      footprintL: p.footprintL,
      footprintW: p.footprintW,
      gapMm: p.gapMm,
      layers: p.layers,
    });
    if (!n.ok) return n;
    loadCount = n.count;
    derived = n;
  }
  const miss = need({ loadCount: loadCount ?? null, furnaceMinutes: p.furnaceMinutes }, [
    { key: 'furnaceMinutes' },
    { key: 'loadCount' },
  ]);
  if (miss.length) return missingResult(miss, '缺炉时或装炉量，外协按周期核，不估分钟数');
  const perPiece = (p.furnaceMinutes + (p.setupMin ?? 0)) / loadCount;
  const amortized = perPiece + (p.setupPerBatchMin ?? 0) / (p.batch ?? 1);
  return ok(
    amortized,
    `(${p.furnaceMinutes}+${p.setupMin ?? 0})/${loadCount} + 准结/${p.batch ?? 1}${derived ? `；装炉量由 ${derived.detail} 算得` : ''}`,
    {
      perPiece: r(perPiece),
      loadCount,
      derivedFrom: derived ? derived.source : null,
      external: true,
      note: '外协工序：分钟数仅内部核算，交期按 排队+工艺+运输 的日历天',
    }
  );
}

/** 表面处理：TD = (前后处理 + 槽时 + 上下挂) / N挂 + Te / n */
export function surfaceTreatment(p) {
  let rackCount = p.rackCount;
  let derived = null;
  if ((rackCount === null || rackCount === undefined)) {
    const n = surfaceRackCount({
      tankAreaDm2: p.tankAreaDm2,
      partAreaDm2: p.partAreaDm2,
      eta: p.eta,
      positionsPerRack: p.positionsPerRack,
      racksPerTank: p.racksPerTank,
    });
    if (!n.ok) return n;
    rackCount = n.count;
    derived = n;
  }
  const miss = need({ rackCount: rackCount ?? null, bathMinutes: p.bathMinutes }, [
    { key: 'bathMinutes' },
    { key: 'rackCount' },
  ]);
  if (miss.length) return missingResult(miss, '缺槽时或装挂量，外协按周期核，不估分钟数');
  const perRack = (p.prePostMinutes ?? 0) + p.bathMinutes + (p.loadMinutes ?? 0);
  const perPiece = perRack / rackCount;
  const amortized = perPiece + (p.setupMin ?? 0) / (p.batch ?? 1);
  return ok(
    amortized,
    `(${perRack})/${rackCount} + 准结/${p.batch ?? 1}${derived ? `；装挂量由 ${derived.detail} 算得` : ''}`,
    {
      perPiece: r(perPiece),
      rackCount,
      derivedFrom: derived ? derived.source : null,
      external: true,
      note: '外协工序：分钟数仅内部核算，交期按日历周期',
    }
  );
}

// ---------------- C 类：检验 ----------------

/**
 * 从已确认尺寸字段推出检验点。
 * 规则：关键尺寸（isKey 且为数值）+ 孔系特征（不论是否关键，孔数与孔位都要检）。
 * 之所以不用"图纸字段总数"：字段里有材料、图幅、比例，那些不产生测量时间。
 */
export function inspectionPointsFromFields(fields) {
  const points = [];
  for (const f of fields ?? []) {
    const isDim = f.key === 'dimension' || f.isDimension === true;
    if (!isDim) continue;
    const numeric = typeof f.valueNum === 'number' && Number.isFinite(f.valueNum);
    const label = String(f.label ?? '');
    if (!(f.isKey && numeric) && !HOLE_SERIES.test(label)) continue;
    const rule = GAUGE_RULES.find((x) => x.match.test(label)) ?? { gauge: '游标卡尺', minutes: 0.3, note: '未匹配专用量具，按卡尺档取' };
    points.push({ name: label, gauge: rule.gauge, minutes: rule.minutes, note: rule.note ?? null });
  }
  return points;
}

/** 终检：t = Σ 量具时间 + 外观 + 记录 + 准结/批量 */
export function inspection(p) {
  const points = p.points ?? [];
  if (points.length === 0) return missingResult(['points'], '缺检验点，无法算检验时间');
  const sum = points.reduce((a, b) => a + Number(b.minutes), 0);
  const total = sum + (p.visualMin ?? 0.5) + (p.recordMin ?? 0.3) + (p.setupMin ?? 0) / (p.batch ?? 1);
  return ok(total, `Σ量具=${sum.toFixed(2)} + 外观${p.visualMin ?? 0.5} + 记录${p.recordMin ?? 0.3}`, {
    pointCount: points.length,
    gaugeSum: r(sum),
  });
}

// ---------------- 汇总 ----------------

/** 按类别套宽放：只有 A 类机加工乘 1.32 */
export function withAllowance(category, min) {
  if (min === null || min === undefined) return null;
  return ALLOWANCE.appliesTo.includes(category) ? r(min * ALLOWANCE.factor) : r(min);
}

/**
 * 汇总一张卡的十道工序。
 * items: [{ step, category, result }]，result 为本模块各函数的返回值。
 */
export function summarize(items) {
  let raw = 0;
  let allowed = 0;
  const missing = [];
  for (const it of items) {
    if (it.result?.min === null || it.result?.min === undefined) {
      missing.push({ step: it.step, missing: it.result?.missing ?? [] });
      continue;
    }
    raw += it.result.min;
    allowed += withAllowance(it.category, it.result.min) ?? 0;
  }
  return { raw: r(raw), withAllowance: r(allowed), missing, complete: missing.length === 0 };
}
