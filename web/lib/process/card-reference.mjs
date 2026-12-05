/**
 * 工序卡页面「灰字参考值」的计算（只读、不落库）。
 *
 * 三条硬约束：
 *   1. 页面上显示的数字必须是算出来的，不是猜的。参数不全就显示「缺 X」，不给估值。
 *   2. 几何量只从已确认的图纸字段反推（φ 取直径、裸数字取厚度、C 取倒角），
 *      反推有歧义时把 warnings 带回页面，让人看到这是推的。
 *   3. 走刀次数没有字段支撑，一律按「单走刀」算，标签写「单走刀下限」，
 *      不许拿 2.5 mm 切深去除余量——那是编参数。
 *
 * 纯函数、无 IO；被 app/drawings/[id]/card/page.tsx 调用。
 */
import {
  turning,
  facing,
  drilling,
  deburring,
  stepAndGroove,
  heatTreatment,
  surfaceTreatment,
  discWeightKg,
} from './time-model.mjs';

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * 45# 钢切削参数下限（《切削用量简明手册》表 1.10，与 web/data/工时参数_45钢_v1.json 的 materials 段一致）。
 * 取区间下限：算出来的是偏大的时间，正好当「不要低于这个数」的下限看。
 * 工序行自带 feed_rate / cut_depth 时优先用卡上的值；spindle_rpm 不用——历史卡里它是 LLM 写的，不可信。
 * verify-card-reference.mjs 会拿这份表和 JSON 对一遍，防止两处漂移。
 */
export const CUT_45 = {
  粗车外圆: { ap: 2, f: 0.2, vc: 80 },
  精车外圆: { ap: 0.2, f: 0.1, vc: 50 },
  车内孔: { ap: 1, f: 0.07, vc: 80 },
  车端面: { ap: 1, f: 0.15, vc: 80 },
  钻孔: { f: 0.1, vc: 20 },
};

/**
 * 40Cr / 304 / 6061 的切削参数下限，与 web/data/工时参数_<材料>_v1.json 的 operations 段一一对应。
 * 数值来源见各 JSON 的 sources 段（表值直接取、材料系数折算、刀具商资料折算三类，逐条标了置信度）。
 * 去毛刺系数来自 DZ 57.5—87 表 8：碳素钢 1.0、不锈钢 2.0、铜铝 0.75；合金钢表未列，暂按 1.0 并在页面标注待标定。
 */
export const CUT_BY_MATERIAL = {
  '40Cr': {
    match: /40\s*Cr|40铬/i,
    deburrCoef: 1.0,
    params: {
      粗车外圆: { ap: 2, f: 0.2, vc: 70 },
      精车外圆: { ap: 0.2, f: 0.1, vc: 45 },
      车内孔: { ap: 1, f: 0.07, vc: 70 },
      车端面: { ap: 1, f: 0.15, vc: 70 },
      钻孔: { f: 0.1, vc: 18 },
    },
  },
  '304': {
    match: /304|0Cr18Ni9|06Cr19Ni10|SUS\s*304/i,
    deburrCoef: 2.0,
    params: {
      粗车外圆: { ap: 1.5, f: 0.15, vc: 50 },
      精车外圆: { ap: 0.2, f: 0.1, vc: 80 },
      车内孔: { ap: 1, f: 0.1, vc: 40 },
      车端面: { ap: 1, f: 0.12, vc: 50 },
      钻孔: { f: 0.08, vc: 12 },
    },
  },
  '6061': {
    match: /6061|6063|Al\s*6061|铝/i,
    deburrCoef: 0.75,
    params: {
      粗车外圆: { ap: 2, f: 0.25, vc: 400 },
      精车外圆: { ap: 0.3, f: 0.1, vc: 500 },
      车内孔: { ap: 1, f: 0.1, vc: 300 },
      车端面: { ap: 1, f: 0.2, vc: 400 },
      钻孔: { f: 0.15, vc: 80 },
    },
  },
};

/** 材料文本 → 参数组。未识别按 45# 试算并在备注里写明。 */
export function resolveCutMaterial(material) {
  const m = String(material ?? '').trim();
  if (!m) return { key: '45#钢', params: CUT_45, deburrCoef: 1.0, note: '材料未知，按 45# 下限试算', known: false };
  for (const [key, g] of Object.entries(CUT_BY_MATERIAL)) {
    if (g.match.test(m)) return { key, params: g.params, deburrCoef: g.deburrCoef, note: `${key} 手册下限`, known: true };
  }
  if (/45#|45\s*钢|碳素结构钢/.test(m)) {
    return { key: '45#钢', params: CUT_45, deburrCoef: 1.0, note: '45# 手册下限', known: true };
  }
  return { key: '未知', params: CUT_45, deburrCoef: 1.0, note: `${m}：无参数表，按 45# 下限试算，不可当定额`, known: false };
}

/**
 * 从 drawing_fields 反推零件几何。
 * 只认已确认（或已修正）的 dimension 行；φ<1 视为形位公差，不当直径。
 */
export function parseGeometry(fields) {
  const warnings = [];
  const phis = [];
  let thickness = null;
  let chamfer = null;
  let holeDia = null;
  let holeCount = null;
  let material = null;
  let quantity = null;

  for (const f of fields ?? []) {
    const key = f.field_key ?? f.fieldKey;
    // corrected_value 常见为空串（未人工修正），?? 不会穿透空串，必须先跳过空值再取 field_value
    const pickText = (...vals) => {
      for (const v of vals) {
        const s = String(v ?? '').trim();
        if (s) return s;
      }
      return '';
    };
    const text = pickText(f.corrected_value, f.correctedValue, f.field_value, f.fieldValue);
    const v = num(f.value_num ?? f.valueNum);

    if (key === 'material') material = text || null;
    if (key === 'quantity') quantity = v;
    if (key !== 'dimension') continue;

    // 孔系：8-φ9 或 4×φ9
    const hole = text.match(/(\d+)\s*[-×x]\s*φ\s*([\d.]+)/i);
    if (hole) {
      holeCount = Number(hole[1]);
      holeDia = Number(hole[2]);
      if (holeDia >= 1) phis.push({ v: holeDia, role: 'hole' });
      continue;
    }

    const phi = text.match(/φ\s*([\d.]+)/);
    if (phi) {
      const d = Number(phi[1]);
      if (d >= 1) phis.push({ v: d, role: 'dia' });
      continue; // φ<1：形位公差（如 φ0.2 位置度），不是直径
    }

    if (/^[A-Z]?\s*C\s*[\d.]+/.test(text) || /倒角\s*C?[\d.]+/.test(text)) {
      const c = text.match(/C\s*([\d.]+)/);
      if (c) chamfer = Number(c[1]);
      continue;
    }

    if (/^[/↗↑⊥∥⌖]\s*[\d.]+/.test(text)) continue; // 跳动/平行度等

    if (v !== null && /^[\d.]+(±[\d.]+)?$/.test(text)) {
      thickness = thickness === null ? v : thickness;
    }
  }

  const dias = phis.filter((p) => p.role === 'dia').map((p) => p.v).sort((a, b) => b - a);
  const odMm = dias[0] ?? null;
  const rest = dias.slice(1);
  const idMm = rest.length ? Math.min(...rest) : null;

  if (rest.length > 1) {
    warnings.push(`除外径外还有 ${rest.length} 个直径（${rest.join('/')}），内孔按最小 φ 取，可能是台阶或分布圆`);
  }
  if (odMm === null) warnings.push('没有可用直径字段，几何量算不了');
  if (thickness === null) warnings.push('没有厚度字段，长度类参数算不了');
  if (holeDia === null) warnings.push('没有孔系标注，钻孔时间算不了');

  return {
    odMm,
    idMm,
    thicknessMm: thickness,
    holeDiaMm: holeDia,
    holeCount,
    chamferMm: chamfer,
    material,
    quantity,
    warnings,
  };
}

/**
 * 发黑/磷化的槽时与前后处理时间（min，单挂口径）。
 *   槽时 20：参数表给 8–20（DZ 57.10—87 + 磷化 85–95℃ 工艺），取上沿——外协内部核算宁可算高；
 *   前后处理 7：除油/酸洗/水洗/热水洗（4 道）+ 脱水防锈/吹干/自检（3 道），每道 1 min，
 *             即口径文档 §5.1「每挂各 0.5–1 min/道」取 1 min 上限，共 7 min。
 * 用这两个值 + N挂=25 + 准结 30/400，复算得 1.15 min/件，与归档值一致（verify-card-reference 会打印核对）。
 */
const BATH_MIN = 20;
const PRE_POST_MIN = 7;

/** 倒角打磨面积（dm²）：内外圆各两条棱，按 C×45° 的斜边宽折算 */
function chamferAreaDm2(geo) {
  if (!geo.odMm || !geo.chamferMm) return null;
  const c = geo.chamferMm;
  const per = 2 * Math.PI * geo.odMm + (geo.idMm ? 2 * Math.PI * geo.idMm : 0);
  return Math.round((per * c) / 10000 * 100) / 100;
}

/** 单件表面积（dm²）：两个端面环 + 外圆柱面，用于槽批装挂量 N=⌊η·A槽/A件⌋ */
function partSurfaceDm2(geo) {
  if (!geo.odMm) return null;
  const od = geo.odMm;
  const id = geo.idMm ?? 0;
  const t = geo.thicknessMm ?? 0;
  const faces = 2 * (Math.PI / 4) * (od * od - id * id);
  const side = Math.PI * od * t;
  const inner = id ? Math.PI * id * t : 0;
  return Math.round(((faces + side + inner) / 10000) * 100) / 100;
}

const wrap = (res, label, note) => ({
  min: res && res.ok ? res.min : null,
  label,
  note: res && res.ok ? `${note}；${res.detail}` : `缺参数：${(res?.missing ?? []).join('、') || '未知'}`,
});

/**
 * 按工序名给出参考值。
 * 返回 { [stepId]: { min, label, note } }，min 为 null 表示这道算不了。
 */
export function referenceForSteps(steps, fields, equipment) {
  const geo = parseGeometry(fields);
  const out = {};
  const mat = resolveCutMaterial(geo.material);
  const matNote = mat.note;
  const eq = equipment ?? null;
  const partArea = partSurfaceDm2(geo);
  const weightKg = geo.odMm && geo.thicknessMm ? discWeightKg({ odMm: geo.odMm, idMm: geo.idMm ?? 0, thicknessMm: geo.thicknessMm }) : null;

  for (const s of steps ?? []) {
    const name = String(s.step_name ?? '');
    const key = /粗车/.test(name) && !/端面/.test(name)
      ? '粗车外圆'
      : /精车/.test(name)
        ? '精车外圆'
        : /镗|内孔/.test(name)
          ? '车内孔'
          : /端面/.test(name)
            ? '车端面'
            : /钻孔/.test(name)
              ? '钻孔'
              : null;
    const P = key ? mat.params[key] : null;

    if (/下料|锯/.test(name)) {
      out[s.id] = { min: null, label: '参考下料', note: '缺毛坯直径（字段里只有成品 φ），下料时间不算' };
      continue;
    }

    if (/热处理/.test(name)) {
      const g = weightKg;
      const ratedLoadKg = s.rated_load_kg ?? eq?.furnace?.ratedLoadKg ?? null;
      const r = heatTreatment({ furnaceMinutes: s.furnace_minutes ?? null, batch: geo.quantity, ratedLoadKg, partWeightKg: g });
      const tail = ratedLoadKg ? '装炉量取设备台账' : '设备台账未填额定装炉量';
      out[s.id] = wrap(r, '参考分摊（炉批）', `${tail}，炉时按外协装炉工艺卡，交期按周期核`);
      continue;
    }

    if (/表面处理|发黑|磷化|氧化|钝化/.test(name)) {
      const tankAreaDm2 = s.tank_area_dm2 ?? eq?.tank?.tankAreaDm2 ?? null;
      const rackCount =
        eq?.rack?.positionsPerRack && eq?.rack?.racksPerTank ? eq.rack.positionsPerRack * eq.rack.racksPerTank : null;
      const r = surfaceTreatment({
        bathMinutes: s.bath_minutes ?? BATH_MIN,
        prePostMinutes: PRE_POST_MIN,
        setupMin: 30,
        batch: geo.quantity,
        tankAreaDm2,
        partAreaDm2: partArea,
        rackCount,
      });
      const tail = `${tankAreaDm2 || rackCount ? '' : '设备台账未填槽体面积/挂具挂位；'}槽时 20 min + 前后处理 7 min（参数表上沿），`;
      out[s.id] = wrap(r, '参考分摊（槽批）', `${tail}交期按周期核`);
      continue;
    }

    if (/台阶|槽/.test(name)) {
      const r = stepAndGroove({
        D1: geo.odMm,
        D2: null, // 台阶直径没有字段支撑
        f: s.feed_rate ?? null,
        vc: mat.params.粗车外圆.vc,
      });
      out[s.id] = wrap(r, '参考切削（单走刀下限）', `台阶直径需人工确认；${matNote}`);
      continue;
    }

    if (/去毛刺|倒角/.test(name)) {
      const area = chamferAreaDm2(geo);
      const r = deburring({ method: 'sanding', sandingAreaDm2: area ?? null });
      const coef = mat.deburrCoef;
      const scaled = r && r.ok && coef !== 1 ? { ...r, min: Math.round(r.min * coef * 100) / 100, detail: `${r.detail}；×${coef}（${mat.key} 磨光系数）` } : r;
      out[s.id] = wrap(
        scaled,
        '参考（砂布轮面积法）',
        area ? `倒角面积 ${area} dm²${coef !== 1 ? `，×${coef} ${mat.key} 系数` : ''}` : '缺倒角标注'
      );
      continue;
    }

    if (/终检|检验/.test(name)) {
      out[s.id] = { min: null, label: '参考检验', note: '检验点须按检验规范逐项列，字段反推不可靠，故不给值' };
      continue;
    }

    if (P) {
      const D = key === '车内孔' ? geo.idMm : geo.odMm;
      const f = s.feed_rate ?? P.f;
      const paramNote = `${matNote}，f=${f}${s.feed_rate ? '（卡上）' : '（手册）'}${P.vc ? `，vc=${P.vc}` : ''}，单走刀`;

      if (key === '钻孔') {
        const r = drilling({ D: geo.holeDiaMm, l: geo.thicknessMm, f, vc: P.vc, k: geo.holeCount });
        out[s.id] = wrap(r, '参考切削（单走刀下限）', `${geo.holeCount ?? '?'}×φ${geo.holeDiaMm ?? '?'}，${paramNote}`);
        continue;
      }
      if (key === '车端面') {
        const r = facing({ D1: geo.odMm, D2: geo.idMm ?? 0, f, vc: P.vc, i: 1 });
        out[s.id] = wrap(r, '参考切削（单走刀下限）', `端面，${paramNote}`);
        continue;
      }
      const ap = s.cut_depth ?? P.ap;
      const r = turning({ D, vc: P.vc, f, ap, Z: ap, l: geo.thicknessMm, yDelta: 4.3 });
      out[s.id] = wrap(r, '参考切削（单走刀下限）', `${key}，${paramNote}`);
      continue;
    }

    out[s.id] = { min: null, label: '无参考公式', note: '该类工序没有对应算法' };
  }

  return { geo, byStep: out };
}
