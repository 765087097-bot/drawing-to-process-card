/**
 * 工序重复与编号唯一性（R20 的判定核心）。
 *
 * 单独成文件、不引入任何依赖，是为了能脱离 Next 直接跑：
 *   node web/scripts/verify-duplicate-steps.mjs
 *
 * 背景：40Cr 那批卡出现两道都叫「热处理（外协）」（step_no 10 与 50），
 * 规则集原来一条都没拦。热处理出现两次本身不是错（调质 + 去应力很常见），
 * 所以要区分「重排」和「两种不同热处理」：
 *   同 step_no 重复            → block（工序号必须唯一）
 *   同 step_name 且内容相同/空 → block（就是重排了一遍）
 *   同 step_name 但内容不同    → warn（名称必须区分，如「调质」「去应力」）
 */

export interface DuplicateStep {
  step_no: string;
  step_name: string;
  step_content?: string | null;
}

export interface DuplicateReport {
  blocks: string[];
  warns: string[];
  ok: boolean;
}

/** 去括号与空白，避免「热处理（外协）」和「热处理」被当成两个名字 */
export function normalizeStepName(name: string): string {
  return (name ?? '').replace(/\s+/g, '').replace(/[（(].*?[）)]/g, '');
}

export function analyzeDuplicateSteps(steps: DuplicateStep[] | null | undefined): DuplicateReport {
  const list = steps ?? [];
  if (list.length === 0) return { blocks: [], warns: [], ok: true };

  const byNo = new Map<string, DuplicateStep[]>();
  for (const s of list) {
    const k = String(s.step_no ?? '').trim();
    if (!k) continue;
    byNo.set(k, [...(byNo.get(k) ?? []), s]);
  }

  const byName = new Map<string, DuplicateStep[]>();
  for (const s of list) {
    const k = normalizeStepName(s.step_name ?? '');
    if (!k) continue;
    byName.set(k, [...(byName.get(k) ?? []), s]);
  }

  const blocks: string[] = [];
  const warns: string[] = [];

  for (const [no, rows] of byNo) {
    if (rows.length < 2) continue;
    blocks.push(`工序号 ${no} 出现 ${rows.length} 次（${rows.map((x) => x.step_name).join('、')}）`);
  }

  for (const [name, rows] of byName) {
    if (rows.length < 2) continue;
    const nos = rows.map((x) => String(x.step_no ?? '').trim()).join('、');
    const contents = rows.map((x) => (x.step_content ?? '').trim());
    const allFilled = contents.every((c) => c.length > 0);
    const distinct = new Set(contents).size === contents.length;
    if (!allFilled || !distinct) {
      blocks.push(`「${name}」重复 ${rows.length} 次且工序内容相同或为空（工序号 ${nos}）`);
    } else {
      warns.push(
        `「${name}」重复 ${rows.length} 次（工序号 ${nos}），内容虽不同但名称一样，须改成可区分的工艺名（如「调质」「去应力」）`
      );
    }
  }

  return { blocks, warns, ok: blocks.length === 0 && warns.length === 0 };
}
