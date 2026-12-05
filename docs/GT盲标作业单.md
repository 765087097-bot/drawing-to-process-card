# GT 盲标作业单（第 8 步准确率验收）

> 目的：得到一份**不依赖 AI 输出**的标准答案，用来计算 K1 严格准确率、全字段严格准确率、漏检率、编造率。
> 规模：3 张图 × 32 行（17 个固定字段 + 15 行尺寸）= 96 行。

## 1. 文件与分工

| 图号 | 图纸文件 | 标注模板 | 标注人 | 复核人 | 完成日期 |
|---|---|---|---|---|---|
| BD-001558/B2 | DWG-0001_p1.png | `_work/gt/BD-001558-B2.csv` | | | |
| RJ-M36 Insert | DWG-0002_p1.png | `_work/gt/RJ-M36-Insert.csv` | | | |
| RJ-M36 Insert | DWG-0003_p1.png | `_work/gt/RJ-M36-Insert-2.csv` | | | |

复核要求：**K1 行 100% 复核**（每图 21 行），**非 K1 行抽检 30%**（每图 11 行 → 抽 4 行）。

## 2. 盲标纪律（必须遵守）

1. 只看 PDF / PNG 原图。**不要打开** `/drawings/[id]/review`、`/drawings/[id]/card`、数据库、`_work/step5_result.json`。
2. 不要参考同事手里的 AI 结果截图，也不要先问"系统识别成什么"。
3. 拿不准就填 `illegible` 并在 `note` 写清原因（遮挡、模糊、跨页、需查标准），**不要猜**。
4. 不要改表头、不要删列；CSV 保持 UTF-8（带 BOM）。

## 3. 每一行怎么填

| 列 | 填法 |
|---|---|
| `presence` | 三选一：`present` 图上有明确值 / `absent` 图上没有这一项 / `illegible` 有但看不清 |
| `truth_value` | 图上原文（可做 NFKC、去空白、大写），文本字段用 |
| `truth_num` | 尺寸行的公称值，只填数字（单位单独填） |
| `tol_upper` / `tol_lower` | 上/下偏差，只填数字；没有公差留空 |
| `unit` | `mm` / `deg` / `in` 等；尺寸行必填 |
| `note` | 多义、跨页、镀前/镀后等写这里 |
| `annotator` | 标注人工号或姓名 |

示例：

| 情况 | 填法 |
|---|---|
| 图上材料写 `45#` | `present`，`truth_value=45#` |
| 图上没有材料栏 | `absent`，`truth_value` 留空 |
| 材料字迹模糊 | `illegible`，`note=右下角材料栏模糊` |
| 尺寸 `φ38±0.2` | `truth_num=38`，`tol_upper=0.2`，`tol_lower=-0.2`，`unit=mm` |
| 尺寸 `63.8 +0.05/-0.05` | `truth_num=63.8`，`tol_upper=0.05`，`tol_lower=-0.05`，`unit=mm` |
| 螺纹 `M36×4`，镀前 6G / 镀后 6H | `thread` 填 `present`，`truth_value` 按图纸原文；`note=镀前6G/镀后6H` |
| 未标数量 | `quantity` 填 `absent` |

尺寸行规则：

- **一行一个公称尺寸**，不要合并；模板预置 15 行，多出的整行删除，不够就复制一行（`seq` 顺延）。
- 公差代号（`H7`、`h6`、`6G` 等）必须先换算成数值上下偏差再填，不能把代号写进 `truth_num`。
- 角度用 `deg`；未注单位按图纸标题栏判定（本批 3 张均为 mm）。
- 参考尺寸、典型值、工艺附注**不算** `present`；只有图上作为要求标注的才算。
- **重复标注合并为一行**：`25x Ø50`、`4-Ø9`、`PITCH×24` 这类，`truth_num` 填单件值（50、9），数量写进 `note`（如 `图上标注 25x`）。不展开成 25 行。
- **同一尺寸在多视图重复出现**只算一行，`note` 写清 `另见 DETAIL Y`；不要把同一处尺寸标两次。
- **数字统一半角小数点**：写 `6.3`，不写 `6,3`；直径写 `Ø`，乘号写 `x`。
- `presence` 只接受 `present` / `absent` / `illegible` 三种，打分脚本按这三个值校验。

## 4. K1 清单（每图 21 行）

固定字段 6 个：`drawing_version`、`material`、`surface_roughness`、`thread`、`quantity`、`unit_system`。
尺寸行 15 个：`dimension`。

非 K1 固定字段 11 个：`drawing_no`、`part_name`、`material_standard`、`heat_treatment`、`surface_treatment`、`general_tolerance`、`hardness`、`weight`、`scale`、`sheet_size`、`notes`。

> 热处理、表面处理当前不在 K1，但仍要标；它们用于全字段准确率和规则联动验收。

## 5. 三张图的特别注意

- **BD-001558/B2**：材料栏可能确实没有，按 `absent` 处理，不要用"常用 45 钢"推断；表面处理看技术要求（热喷锌）；比例、图幅照标题栏抄。
- **RJ-M36 Insert（两张）**：材料牌号是 `1.7225`；粗糙度是 `Rz 10`，不要写成 `Ra`；螺纹有镀前/镀后两种状态，`truth_value` 按原文，补充写 `note`；硬度、重量若图上没有就 `absent`。
- 两张 RJ 是不同图纸，**分别独立标注**，不要复制粘贴。

## 6. 复核记录（复核人填写）

| 图号 | K1 复核 | 非 K1 抽检行（seq） | 一致 | 分歧 | 处理方式 | 复核人/日期 |
|---|---|---|---|---|---|---|
| BD-001558/B2 | /21 | | | | | |
| RJ-M36 Insert | /21 | | | | | |
| RJ-M36 Insert-2 | /21 | | | | | |

抽检方法：在 Excel 里给 11 个非 K1 行加 `=RAND()`，排序后取前 4 行。

分歧处理：以图纸为准修正 `truth_value`，并在 `note` 追加 `复核修正：原值→新值（复核人/日期）`；不要删除标注人原记录。

## 7. 完成判定与出数

```bash
node _work/gt/score_accuracy.mjs --check   # 必须全部通过：无空 presence、AI 字段全覆盖
node _work/gt/score_accuracy.mjs           # 输出四项指标 + 差异清单
```

通过标准：

- `--check` 无报错（脚本校验：无空 `presence`、无重复字段、尺寸有 `truth_num`、`absent` 不填值、AI 字段全覆盖）；
- 人工确认：每张图 32 行都有 `annotator`，K1 行都有 `reviewer`（脚本不校验这两列）；
- 输出 `accuracy_result.json`，报告中按"原始计数"写（例：K1 18/21），**不要用百分比下结论**。

## 8. 交回与注意

- 交回：覆盖 `_work/gt/` 下 3 个 CSV 即可，文件名不要改。
- 标注期间不要运行 `node _work/test_step5.mjs --revert-only`，它会把系统里的核对状态重置；GT 是独立 CSV，不受影响，但现场演示状态会丢。
- 同义词只有工艺负责人确认后才写入 `_work/gt/synonyms.json`；不要为了"提高准确率"临时加等价关系。

## 9. 预填与 K1 复核的操作流程

分工原则：预填与复核必须在**两个互不可见的对话**里完成，否则复核没有意义。

| 步 | 谁 | 操作 | 产出 |
|---|---|---|---|
| 1 | 预标员 | 新开对话，输入 `/gt-annotator`，按图输出全部 32 行 | `_work/gt/prefill/<图号>.csv` |
| 2 | 复核员 | **另开一个对话**，输入 `/k1-reviewer`，只凭图纸重标 21 个 K1 行 + 4 个抽检行 | `_work/gt/k1/<图号>.csv` |
| 3 | 任何人 | `node _work/gt/compare_k1.mjs` | 分歧清单（字段、双方值、差异项） |
| 4 | 复核人 | 逐条看双方 `evidence`，以图纸为准改主模板 | `_work/gt/<图号>.csv` 的 `truth_*` 列 |
| 5 | 任何人 | `--check` 通过后跑指标 | `accuracy_result.json` |

补充规则：

- 第 2 步的人/Agent 在标注阶段不得打开 `_work/gt/prefill/`，也不得看主模板已填的 `truth_*`。
- 第 4 步的分歧处理仍按第 6 节：`note` 追加 `复核修正：原值→新值（复核人/日期）`，不删原记录。
- 口径提醒：AI 预填 + AI 复核只能称为"AI 辅助预检"。报告中若要写"人工 K1 复核"，第 2 步必须由自然人完成，并在 `reviewer` 列留下姓名。两者不能混写。

### 9.1 BD-001558/B2 已裁决事项（2026-11-25）

| 事项 | 预填 | 复核 | 裁决 | 依据 |
|---|---|---|---|---|
| `sheet_size` | A1 | absent | 采信 A1 | 图上左上图框标有 ISO A1 |
| `25x Ø50` / `25x R6` | 未写 25x | 写 25x | 合并 1 行，数值不变，note 记 25x | 9 节多重性口径 |
| `PITCH 13,27 TYP` | 未收录 | 收录为 present | **不采纳** | 参考尺寸/TYP 不计 present |
| `25x Ø46 ±0.2` | 漏行 | 有 | **补进 GT**，seq=25，`is_key=N` | 复核与图纸一致 |

结论：BD 预处理差异 3 项已清零；剩余"仅预填有"的 7 行是非 K1 字段，复核范围外，不算分歧。BD 该图 GT 可作为评分输入。
