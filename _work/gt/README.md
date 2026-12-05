# 准确率标注与评分（Ground Truth）

本目录用于第 8 步的识别准确率验收。口径已定：**K1 严格准确率 + 全字段严格准确率 + 漏检率 + 编造率**；标注方式：**单人盲标 + K1 100% 复核 + 非 K1 抽检 30%**。

## 文件

```
_work/gt/
├─ README.md              本说明
├─ synonyms.json          同义词表（默认空，需工艺员确认后填）
├─ make_templates.mjs     按当前 3 张样图生成标注模板
├─ score_accuracy.mjs     校验 + 打分
├─ BD-001558-B2.csv       标注模板
├─ RJ-M36-Insert.csv
└─ RJ-M36-Insert-2.csv

> 操作细则见 `docs/GT盲标作业单.md`。
```

## 标注步骤（必须盲标）

1. **先只看 PDF/图片**，不要打开系统的核对页，也不要看 `drawing_fields`。目的是避免被 AI 结果锚定。
2. 打开对应 CSV，逐行填写：
   - `presence`：`present`（图上有明确值）/ `absent`（图上没有这一项）/ `illegible`（有但看不清）。
   - `truth_value`：图上原文或规范化后的文本值。
   - 尺寸行：填 `truth_num`（公称值）、`tol_upper`、`tol_lower`、`unit`；没有公差就留空。
   - `note`：多义、遮挡、跨页等情况写清楚。
   - `annotator`：标注人。
3. 模板里预置了 17 个固定字段和 15 行尺寸。**多出来的尺寸行请删除，不够请复制行**；不要留 `presence` 为空的行。
4. 第二个人复核：**100% 复核所有 `is_key=Y` 的行**，再随机抽 30% 非 K1 行；复核人填 `reviewer`、`reviewed_at`。
5. 复核完成后运行：

```bash
node _work/gt/score_accuracy.mjs --check   # 先检查标注完整性
node _work/gt/score_accuracy.mjs           # 再打分
```

## 字段与 K1 口径

K1 以 `web/lib/ai/fields.ts` 为准：

- 图纸版本 `drawing_version`
- 材料牌号 `material`
- 表面粗糙度 `surface_roughness`
- 螺纹/连接规格 `thread`
- 数量 `quantity`
- 单位制式 `unit_system`
- 所有尺寸与公差 `dimension`

热处理、表面处理**不在 K1**（按当前设计由规则 R17/R18 联动检验项补偿）。如果工艺负责人要求把它们纳入 K1，把对应行的 `is_key` 改成 `Y` 即可，评分脚本会自动跟随。

## “算对”的规则

- 文本：NFKC 规范化、去所有空白、转大写后完全一致。例：`SUS 304L` = `sus304l`。
- 尺寸：公称值相等，且上偏差、下偏差、单位全部一致。`φ20H7` 必须先换成数值公差再填，不能把 `H7` 直接写进 `truth_value`。
- 尺寸匹配：按公称值匹配，不依赖顺序；同公称值多个时，取公差最接近的一条。
- 空值：图上没有就填 `absent`，系统输出 null 才算对；输出了值算**编造**。
- 看不清：填 `illegible`，不计入分母，但单独统计数量。
- 同义词：只认 `synonyms.json` 里工艺员确认过的等价关系；默认空，程序不会自行把 `SUS304L` 等价成 `SUS304`。

## 指标定义

| 指标 | 分子 | 分母 |
|---|---|---|
| K1 严格准确率 | K1 中“present 且一致”+“absent 且输出为空” | K1 已标注行（不含 illegible） |
| 全字段严格准确率 | 全部字段中“present 且一致”+“absent 且输出为空” | 全部已标注行（不含 illegible） |
| 漏检率 | GT 为 present、系统为空或缺失 | GT 为 present 的行 |
| 编造率 | GT 为 absent、系统输出了非空值 | GT 为 absent 的固定字段行 |
| 多余尺寸数（附加） | 系统抽到、但 GT 没有对应公称值的尺寸 | 只报数量，不混入编造率 |

> 3 张图只能报原始计数（如 38/42），不要用百分比下“准确率 90%”的结论；样本量不支持。

## 注意

- 评分读取的是**原始识别值**（`field_value` / `value_num`），不是人工改后的 `corrected_value`，否则会把人工修正算成模型功劳。
- 如果 `--check` 报“AI 字段未被 GT 覆盖”，说明标注漏了字段，先补标注再打分。
- 标注完成后不要再用 `test_step5.mjs --revert-only`，它会把核对状态重置；GT 是独立 CSV，不受影响，但系统内的确认记录会清空。
