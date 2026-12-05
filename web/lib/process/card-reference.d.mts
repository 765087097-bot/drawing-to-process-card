/**
 * card-reference.mjs 的类型声明（源文件是纯 JS，供 Node 脚本复用，
 * 这里只声明页面调用到的部分）。
 */

export interface RefGeometry {
  odMm: number | null;
  idMm: number | null;
  thicknessMm: number | null;
  holeDiaMm: number | null;
  holeCount: number | null;
  chamferMm: number | null;
  material: string | null;
  quantity: number | null;
  warnings: string[];
}

export interface RefItem {
  min: number | null;
  label: string;
  note: string;
}

export interface RefResult {
  geo: RefGeometry;
  byStep: Record<string, RefItem>;
}

export function parseGeometry(fields: unknown[]): RefGeometry;

export function referenceForSteps(
  steps: { id: string; step_name: string; spindle_rpm?: number | null; feed_rate?: number | null; cut_depth?: number | null }[],
  fields: unknown[],
  /** 设备台账（额定装炉量/槽体面积/挂具挂位）；不传则炉批与槽批按缺参数处理 */
  equipment?: {
    furnace?: { ratedLoadKg?: number | null };
    tank?: { tankAreaDm2?: number | null };
    rack?: { positionsPerRack?: number | null; racksPerTank?: number | null };
  } | null
): RefResult;
