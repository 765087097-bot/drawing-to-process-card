# score_accuracy.mjs 输入契约与接入结论

> 依据：`_work/gt/score_accuracy.mjs`（实读源码，2026-11-27）。本文件只描述脚本当前行为，不改动脚本。
> 配套脚本：`dim_recall.mjs`（尺寸召回诊断），契约差异见第 7 节。

## 1. 脚本读什么、从哪里读

| 项 | 实际行为 |
|---|---|
| GT 文件目录 | `_work/gt/` **顶层**所有 `*.csv`（`readdirSync` 按扩展名过滤；`k1/`、`prefill/` 子目录不会被读取） |
| 环境变量 | 解析 `web/.env.local`，取 `NEXT_PUBLIC_SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY`；脚本不打印密钥 |
| AI 识别值来源 | Supabase 表 `drawing_fields`，按 `drawing_id=eq.<id>` 查询，字段：`field_key, seq, field_value, corrected_value, value_num, tol_upper, tol_lower, unit, review_status` |
| 评分用的 AI 值 | **原始识别值** `field_value` / `value_num`；**不读** `corrected_value`（人工修正不计模型功劳） |
| 同义词表 | `_work/gt/synonyms.json`，当前为空数组；非表内等价关系程序不承认 |
| 输出 | 结果写入 `_work/gt/accuracy_result.json`（固定字段/尺寸/编造/漏检/未覆盖明细与汇总指标） |

## 2. GT CSV 列契约

表头必须沿用现有 17 列：

```
drawing_id, drawing_no, file_name, field_key, seq, field_label, is_key,
presence, truth_value, truth_num, tol_upper, tol_lower, unit, note,
annotator, reviewer, reviewed_at
```

逐列校验规则（`--check` 与打分共用）：

| 列 | 规则 |
|---|---|
| `drawing_id` | 首行缺失即报错；用于关联 `drawing_fields`，必须与库里记录一致 |
| `presence` | 仅接受 `present` / `absent` / `illegible` / 空；其它值报 `presence 非法`。空值计入"未标注"，`--check` 不通过；`illegible` 不计入打分分母 |
| 固定字段（非 `dimension`） | 同一 `field_key` 不得重复；`present` 时 `truth_value` 规范化后必须非空；`absent` 时不得填 `truth_value` |
| `dimension` 行 | `seq` 不得重复；`present` 时 `truth_num` 必须是有限数字 |
| `truth_value` | 文本字段真值；规范化：NFKC → 去全部空白 → 大写 → 同义词表归并 |
| `truth_num` / `tol_upper` / `tol_lower` | 尺寸公称值与上下偏差，纯数字；空表示未注公差 |
| `unit` | 单位归一：`mm/毫米/millimeter/millimetre→mm`；`um/μm/µm/微米→μm`；`in/inch/英寸/"→inch`；**`deg` 不在别名表内**，按原文小写直比 |
| `annotator` / `reviewer` / `reviewed_at` | 脚本**不校验**这三列；作业单要求真人签字是流程约束，程序不强制 |

## 3. 匹配与判等规则

- **固定字段**：按 `field_key` 一一对应；文本 `canonText` 完全一致才算对。
- **尺寸**：先按 `truth_num` 公称值相等（容差 1e-6）配对；同公称值多条时取偏差距离最近的一条；再比较上偏差、下偏差、单位全部一致才算 `correct`。
- **偏差距离**：上/下偏差成对比较；一侧空一侧有数记 1000 惩罚分。
- **空值语义**：GT 为 `absent` 且 AI 输出为空 → `correct`；GT 为 `absent` 而 AI 输出非空 → `hallucination`（编造）。
- **漏检**：GT 为 `present` 而 AI 无对应值 → `miss`。
- **多余尺寸**：AI 抽到、GT 无同公称值的尺寸，记 `extra_dimension`，只报数量，不计入编造率。

## 4. 仲裁后数据能否直接喂？

**结论：表头与字段结构兼容，仲裁成品可以直接喂；但必须先完成下面 5 项处理，否则会静默出错或被剔出分母。**

1. **落点目录**：脚本只读 `_work/gt/` 顶层 CSV。仲裁定稿必须以同名 CSV 放到顶层（本地基阶段只在 `adjudication/` 产出，不改顶层）；`k1/`、`prefill/` 里的文件不会被评分。
2. **`presence` 词表**：只允许 `present/absent/illegible`。现状 RJ-Insert-2 的 `general_tolerance` 顶层写成 `illegible`、预填写成 `unreadable`——`unreadable` 不在脚本词表内，会被判非法 presence 并跳过；定稿前统一为 `illegible`。
3. **present 行必须有值**：固定字段 `present` 缺 `truth_value`、尺寸 `present` 缺 `truth_num`，`--check` 直接报错；`absent` 行不得带值。
4. **真值来源纪律**：仲裁定稿的 `truth_value/truth_num/tol_*/unit` 必须来自人工对照图纸的裁决值；本目录 `needs_human=1` 的行在裁决前不得回填。禁止把 prefill 值或模型输出当作定稿真值。
5. **`drawing_id` 保持原值**：评分靠它关联 AI 记录；若换新图或改 ID，库里必须有对应 `drawing_fields`，否则整行判 `miss`。

### 需要新增/修改的列或字段

- **列本身不用新增**：现有 17 列已满足脚本输入。
- **建议在仲裁流程中补写**（脚本不读、但属于交付合规）：`annotator`=盲标人工号、`reviewer`=复核真人姓名、`reviewed_at`=日期；`note` 记录裁决依据与"原值→新值"。
- **需要一个转换/落盘步骤**（建议放在仲裁之后、打分之前）：
  1. 读取 `adjudication/adjudication_sheet.xlsx` 中 `needs_human=0` 且状态为 `AGREE_ALL/TEXT_VARIANT` 的行，以及人工裁决完成的行；
  2. 按顶层模板列顺序回填生成新 CSV（不覆盖本目录与旧文件，先出草稿再过 `--check`）；
  3. 统一 presence 词表、小数写法（半角小数点）、单位写法；
  4. 跑 `node _work/gt/score_accuracy.mjs --check`，通过后再正式打分。

## 5. 会静默出错的坑（务必逐条核对）

1. **欧洲小数逗号不会被评分脚本归一**：`score_accuracy.mjs` 的文本规范化只做 NFKC、去空白、大写，**不做 `,`→`.` 转换**。`Ra 6,3` 与 `Ra 6.3` 会被判文本不一致（对比：`compare_k1.mjs` 比对时会把小数逗号视为同值，两个脚本口径不同）。定稿 `truth_value` 统一用半角小数点。
2. **公差空值与 0 不等价**：`dimEqual` 用 `eqNum` 比较，`null` 与 `0` 不相等；一侧空一侧填 0 会判 `wrong`。未注公差两侧都留空，或都填 0，口径要一致。
3. **`deg` 单位无别名**：单位归一表只覆盖 mm/μm/inch；角度 `deg` 靠原文小写直比，AI 侧若写成 `°` 或 `degree` 会单位不符。
4. **同义词表为空**：`SUS304L` 不会自动等价 `SUS 304 L`；工艺负责人未确认前不要临时加等价关系来"提高准确率"。
5. **Supabase 不可达时不中断打分**： fetch 失败只 push 一条 error，`aiRows=[]` 继续算，会把所有 present 行打成 `miss`，指标虚低但不一定显眼；打分前先确认查询成功。
6. **人工修正被忽略是设计行为**：`corrected_value` 不参与评分；若某字段 AI 原值为空、仅人工改后有值，GT present 仍记 `miss`，不要误读为脚本漏读。
7. **尺寸按公称值贪心配对**：同公称值多条时取偏差最近者；公称值录错会配错对，且不会报"无法匹配"。仲裁尺寸行务必核对 `truth_num`。
8. **`illegible` 不计分母**：遮挡/看不清的行不进准确率、漏检、编造率任何分母；若把应 `present` 的行标成 `illegible`，会人为缩小分母、抬高指标。
9. **AI 字段未被 GT 覆盖**：`--check` 会列出 `AI 字段未被 GT 覆盖`；漏标字段需补 GT 行，而不是从 AI 侧删。
10. **样本量提示**：脚本在已标注 <30 行时会提示"只能报原始计数，不要下百分比结论"；本批仅 3 张图，报告按原始计数写。

## 6. 仲裁产物与脚本输入的对应关系

| 本目录产物 | 用途 |
|---|---|
| `diff_three_way.csv/.json` | 三方分歧清单；`status=AGREE_ALL/TEXT_VARIANT` 可进入定稿候选，其余 `needs_human=1` 行必须人工裁决 |
| `adjudication_sheet.xlsx/.csv` | 人工复核工作台；三源值并排，不含任何脚本代写的真值 |
| 定稿 CSV（未来在顶层生成） | 唯一被 `score_accuracy.mjs` 读取的 GT 输入 |

## 7. 附：`dim_recall.mjs` 契约差异

- 直接用 `@supabase/supabase-js` 客户端连库，查 `drawing_fields` 中 `field_key=dimension` 的 `field_value/value_num/tol_upper/tol_lower/unit`。
- 召回匹配只看公称值：`|AI value_num - GT truth_num| < 0.011` 即命中，**不比对公差与单位**；公差一致性由 `score_accuracy.mjs` 负责。
- GT 侧口径：`presence=present` 且 `truth_num` 为有限数字才计入召回分母。
