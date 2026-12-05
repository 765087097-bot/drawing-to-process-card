import crypto from 'node:crypto';

/**
 * 字段集指纹：判断一张工序卡是不是"基于当前字段"生成的。
 *
 * 起因：图纸重解析后字段变了，但旧卡还在，页面上看不出哪一版对。
 * 卡是字段的派生结果，字段一变，卡就必须重生成——指纹是这条规则的执行依据。
 *
 * 只把"会进入生成"的字段算进去（与 generate / validate 的口径一致）：
 *   - 跳过 pending（还没人确认）与 rejected（已否决）；
 *   - dimension 只看 value_num 与上下偏差，不看展示文本；
 *   - 普通字段用人工修正值优先。
 */
export interface FingerprintField {
  field_key: string;
  field_value: string | null;
  corrected_value: string | null;
  value_num: number | null;
  tol_upper: number | null;
  tol_lower: number | null;
  unit: string | null;
  review_status: string;
}

export function fieldSetHash(rows: FingerprintField[]): string {
  const parts: string[] = [];
  for (const f of rows) {
    if (f.review_status === 'pending' || f.review_status === 'rejected') continue;
    if (f.field_key === 'dimension') {
      if (f.value_num === null) continue;
      parts.push(
        ['dimension', f.value_num, f.tol_upper ?? '', f.tol_lower ?? '', f.unit ?? ''].join('|')
      );
      continue;
    }
    const value = (f.corrected_value ?? f.field_value ?? '').trim();
    // 与生成路由的口径保持一致：普通字段只要不是"值为空且没有数值"就要计入
    if (!value && f.value_num === null) continue;
    parts.push([f.field_key, value].join('|'));
  }
  parts.sort();
  return crypto.createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
}
