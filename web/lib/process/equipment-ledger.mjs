/**
 * 设备台账读取与校验（工时模型唯一的外部输入）。
 *
 * 为什么单独一个文件：装炉量、装挂量、槽体面积这三项 Agent 不许估，
 * 只能来自设备铭牌、炉膛实测和挂具图纸。台账没填全时，热处理与发黑
 * 只能返回「缺设备参数」，页面不许显示区间冒充结果。
 *
 * 数据源：web/data/设备台账.json（由工厂设备科填写；本地直接改文件，
 * 生产环境改完重新部署一次生效，避免在线改动导致同一批卡两次算出不同值）。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

/** 纯函数：把台账 JSON 归一成计算结果可用的形状，顺便算出还缺什么 */
export function resolveEquipment(raw) {
  const j = raw ?? {};
  const furnace = {
    ratedLoadKg: num(j.furnace?.ratedLoadKg),
    hearthL: num(j.furnace?.hearthL),
    hearthW: num(j.furnace?.hearthW),
    hearthH: num(j.furnace?.hearthH),
  };
  const tank = { tankAreaDm2: num(j.tank?.tankAreaDm2) };
  const rack = {
    positionsPerRack: num(j.rack?.positionsPerRack),
    racksPerTank: num(j.rack?.racksPerTank),
  };

  const missing = [];
  if (!furnace.ratedLoadKg) missing.push('furnace.ratedLoadKg');
  if (!tank.tankAreaDm2) missing.push('tank.tankAreaDm2');
  if (!rack.positionsPerRack) missing.push('rack.positionsPerRack');

  return {
    configured: j.configured === true,
    filledBy: j.filledBy ?? null,
    filledAt: j.filledAt ?? null,
    furnace,
    tank,
    rack,
    // 炉批能不能算：只要有额定装炉量就够（炉膛尺寸只用于单层摆放校核）
    heatReady: Boolean(furnace.ratedLoadKg),
    // 槽批能不能算：槽体面积或挂位有一个就能出数，两个都有更准
    surfaceReady: Boolean(tank.tankAreaDm2 || rack.positionsPerRack),
    missing,
  };
}

/** 读 JSON；文件缺失或写坏了都返回全空台账 + 原因，不让页面整页崩 */
export function loadEquipment() {
  try {
    const p = path.join(process.cwd(), 'data', '设备台账.json');
    return resolveEquipment(JSON.parse(readFileSync(p, 'utf8')));
  } catch (e) {
    return { ...resolveEquipment(null), error: String(e && e.message ? e.message : e) };
  }
}
