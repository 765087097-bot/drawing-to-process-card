/**
 * 评测口径 v3：把「配对与归一」写成代码，两条识别链共用。
 *
 * v2 只定义了四种原子状态和各率的分母，没有规定两件最容易出错的事：
 *   1. 尺寸（dimension）是不定长列表，按顺序配对会把「读对了但顺序不同」判成值错；
 *   2. 有些字段真值是推定的（单位制式、图幅），混在主分母里会拉高或拉低所有比率。
 * v3 补上这两条，公式与四态定义不变。
 *
 * 三条规则：
 *   A. 尺寸按「归一后多重集合匹配」，顺序无关；`n-φd` 与 `φd×n` 同义；φ/Ø/ϕ 统一；
 *      mm/μm 等单位后缀、全角符号、μ/µ 统一。前导 Φ 视为记法差异，单独计数（phiOnly）。
 *   B. 数量/批量按数值比（真值有数值时），不比字符串。
 *   C. 真值推定字段（单位制式 unit_system、图幅 sheet_size）单列，不进主指标分母。
 *
 * 文本类字段仍要求归一等值——不按「首个数字相同」放过，否则漏掉尾缀也能蒙混过关。
 * 系统多出的尺寸条目不静默丢弃，单列 extra 并计入精确率分母。
 */

export const PRESUME_LABELS = new Set([
  '单位制式', '图幅',
  'unit_system', 'sheet_size',
]);

export function isPresume(label) {
  return PRESUME_LABELS.has(String(label ?? '').trim());
}

export function canon(s) {
  let t = String(s ?? '').trim();
  // 全角 → 半角
  t = t.replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  // 直径符号与微米符号统一
  t = t.replace(/[Øϕ⌀φ]/g, 'Φ');
  t = t.replace(/[μµ]/g, 'u');
  // 中文标点 → 英文，波浪号统一
  t = t.replace(/[，、]/g, ',');
  t = t.replace(/[～〜]/g, '~');
  t = t.replace(/\s+/g, '');
  // 8-φ9 → Φ9×8（数量记法与直径分开写也是同一件事）
  t = t.replace(/^(\d+)[-x×]Φ(\d+(?:\.\d+)?)$/i, 'Φ$2×$1');
  // 尾随单位剥离
  t = t.replace(/(mm|um|°|个|件)$/, '');
  return t.toLowerCase();
}

/** 数值 + 上下偏差解析（与 score-fields v2 同一容差） */
export function parseDim(s) {
  const t = canon(s);
  const num = t.match(/-?\d+(?:\.\d+)?/);
  const pm = t.match(/±(\d+(?:\.\d+)?)/);
  const pair = t.match(/\+(\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)/);
  return {
    num: num ? Number(num[0]) : null,
    up: pm ? Number(pm[1]) : pair ? Number(pair[1]) : null,
    low: pm ? -Number(pm[1]) : pair ? Number(pair[2]) : null,
    hasPhi: /Φ/.test(t),
  };
}

/** 尺寸/数值比较：返回是否相等，以及"仅差前导 Φ"的记法差异 */
export function dimEq(a, b) {
  const A = parseDim(a);
  const B = parseDim(b);
  if (A.num === null || B.num === null) {
    return { eq: canon(a) === canon(b), phiOnly: false };
  }
  const dv = Math.abs(A.num - B.num) <= 0.005;
  const du = (A.up === null && B.up === null) || (A.up !== null && B.up !== null && Math.abs(A.up - B.up) <= 0.001);
  const dl = (A.low === null && B.low === null) || (A.low !== null && B.low !== null && Math.abs(A.low - B.low) <= 0.001);
  const eq = dv && du && dl;
  return { eq, phiOnly: eq && A.hasPhi !== B.hasPhi };
}

export const textEq = (a, b) => canon(a) === canon(b);

const isQuantity = (label) => ['数量', '数量/批量', 'quantity'].includes(String(label ?? '').trim());

/**
 * 打分。rows: { drawingNo, label, isDim, truthStatus, truth, pred }
 * 返回 { present, correct, wrong, missing, extra, phiOnly, presumed, absent, absentOk, halluc, docs, docAll }
 */
export function scoreRows(rows) {
  const out = {
    present: 0, correct: 0, wrong: 0, missing: 0, extra: 0, phiOnly: 0,
    presumed: 0, absent: 0, absentOk: 0, halluc: 0, docs: 0, docAll: 0, extraRows: [],
    dimDetail: [],
  };
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.drawingNo)) by.set(r.drawingNo, []);
    by.get(r.drawingNo).push(r);
  }

  for (const [drawingNo, list] of by) {
    out.docs += 1;
    // 负样本
    for (const r of list) {
      if (r.truthStatus === 'present') continue;
      out.absent += 1;
      if (!String(r.pred ?? '').trim() || r.pred === '(缺行)' || r.pred === '(空)') out.absentOk += 1;
      else out.halluc += 1;
    }

    // 推定字段：单列，不进主分母
    const presumedRows = list.filter((r) => r.truthStatus === 'present' && isPresume(r.label));
    out.presumed += presumedRows.length;

    const present = list.filter((r) => r.truthStatus === 'present' && !isPresume(r.label));
    const dimTruth = present.filter((r) => r.isDim);
    const dimPool = list
      .filter((r) => r.isDim && r.truthStatus === 'present' && r.pred && r.pred !== '(缺行)' && String(r.pred).trim() !== '')
      .map((r) => r.pred);

    let dimHit = 0;
    for (const t of dimTruth) {
      const i = dimPool.findIndex((v) => dimEq(t.truth, v).eq);
      if (i >= 0) {
        const hit = dimPool[i];
        dimPool.splice(i, 1);
        dimHit += 1;
        const po = dimEq(t.truth, hit).phiOnly;
        if (po) out.phiOnly += 1;
        out.dimDetail.push({ drawingNo, truth: t.truth, pred: hit, matched: true, phiOnly: po });
      } else {
        out.dimDetail.push({ drawingNo, truth: t.truth, pred: '(缺行)', matched: false, phiOnly: false });
      }
    }
    // 真值有的尺寸没配上 → 漏识
    const dimMiss = dimTruth.length - dimHit;
    // AI 多给的尺寸 → 多余条目（进精确率分母，不静默忽略）
    out.extra += dimPool.length;
    for (const v of dimPool) out.extraRows.push({ drawingNo, value: v });

    let ok = 0;
    let miss = 0;
    let wrong = 0;
    for (const r of present) {
      if (r.isDim) continue;
      const pred = String(r.pred ?? '').trim();
      const empty = pred === '' || pred === '(缺行)' || pred === '(空)';
      if (empty) { miss += 1; continue; }
      const good = isQuantity(r.label) ? dimEq(r.truth, pred).eq : textEq(r.truth, pred);
      if (good) ok += 1;
      else wrong += 1;
    }

    const p = present.length;
    const c = ok + dimHit;
    out.present += p;
    out.correct += c;
    out.wrong += wrong;
    out.missing += miss + dimMiss;
    if (c === p && p > 0) out.docAll += 1;
  }

  out.produced = out.correct + out.wrong + out.halluc + out.extra;
  return out;
}

export function rates(s) {
  const div = (a, b) => (b ? a / b : null);
  return {
    检测率: div(s.correct + s.wrong, s.present),
    严格正确率: div(s.correct, s.present),
    精确率: div(s.correct, s.produced),
    召回率: div(s.correct, s.present),
    漏识率: div(s.missing, s.present),
    值错率: div(s.wrong, s.present),
    幻觉率: div(s.halluc, s.absent),
    负样本正确率: div(s.absentOk, s.absent),
    文档级全对率: div(s.docAll, s.docs),
  };
}

/** Wilson 95% 区间 */
export function wilson(k, n) {
  if (!n) return null;
  const z = 1.96;
  const p = k / n;
  const den = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / den;
  const h = (z / den) * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, c - h), Math.min(1, c + h)];
}
