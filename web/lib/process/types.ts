/** 第 5 步共享类型：图纸字段快照 → 生成 prompt / 校验 / 页面 */

export interface FieldSnapshot {
  key: string;
  label: string;
  /** 人工确认后的值（corrected_value 优先于 AI 原值） */
  value: string;
  unit: string | null;
}

export interface DimensionSnapshot {
  /** 公称值 */
  nominal: number;
  tolUpper: number | null;
  tolLower: number | null;
  unit: string | null;
  /** 图纸原文，如 "φ150 h7" */
  order: number;
}
