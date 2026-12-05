# GT 真盲标工作区（A 口径：真盲标重标）

本目录是 GT「真盲标」的独立工作区：模板只携带结构列，truth 相关列全部由人工从零填写。标注与复核期间禁止接触任何 AI 识别结果，纪律细则与角色权限见 `docs/GT盲标作业单_A口径.md`（角色术语对齐 `docs/角色权限与可见性规范.md`）。

## 1. 文件清单

| 文件 | 说明 |
|---|---|
| `BD-001558-B2_blind.csv` | BD-001558-B2 空白盲标模板，42 行（K1 30 / 非 K1 12） |
| `RJ-M36-Insert_blind.csv` | RJ-M36-Insert 空白盲标模板，32 行（K1 21 / 非 K1 11） |
| `RJ-M36-Insert-2_blind.csv` | RJ-M36-Insert-2 空白盲标模板，32 行（K1 21 / 非 K1 11） |
| `make_blind_templates.mjs` | 生成 / 重建三份空白模板；只搬结构列（0-6），truth 列（7-16）强制留空 |
| `check_blind.mjs` | 盲标 CSV 结构与填写规范校验，两阶段模式 |
| `review_sample.csv` | 复核抽样清单，合计 82 行（BD 34 / RJ 24 / RJ2 24） |
| `README.md` | 本说明 |

模板固定 17 列：`drawing_id, drawing_no, file_name, field_key, seq, field_label, is_key, presence, truth_value, truth_num, tol_upper, tol_lower, unit, note, annotator, reviewer, reviewed_at`。

> **待决事项（发标前必须确认）**：BD 的 `dimension` 共 25 行，其中 `seq=25` 一行在顶层基线里 `is_key=N`，且 `field_label` 是「尺寸」而非「尺寸与公差」，疑似 AI 扩行时新增。因此 BD 的 K1 计数是 30（6 个固定字段 + 24 条尺寸），并非 6+25=31。该行既不在 K1 100% 复核范围内，也没有被本次 30% 抽样抽中。处理建议：若工艺负责人确认该行属于关键尺寸，把顶层与模板该行的 `is_key` 改为 `Y` 并补入复核；若确认不属 K1，则仍建议对该行单独做 100% 复核——它是 AI 新增行，编造风险最高。

## 2. 操作顺序

所有命令在项目根目录执行（Node 环境）。

### 2.1 发标（GT 管理员）

确认三份空白模板已就位；如需补建模板：

```bash
node _work/gt/blind/make_blind_templates.mjs
```

预期输出：逐份打印 `已生成：<文件>（<行数> 行 / K1 <n> / 非K1 <n> / 尺寸 <n>）`；目标已存在时打印 `跳过（已存在，保护已填标注）：<文件>`。随后按图纸把模板一次只发一人。

### 2.2 填标（标注员）

只看图纸原图与本人模板，逐行填 `presence / truth_value / truth_num / tol_upper / tol_lower / unit / note / annotator`；dimension 行填公称数字，公差代号须换算成数值偏差。本阶段不跑校验命令，交回前自检 `presence` 不留空。

### 2.3 收标

三份模板全部回收，确认文件名未改、行数未被删改。

### 2.4 校验 · 阶段一（标注阶段）

```bash
node _work/gt/blind/check_blind.mjs --stage=annotate
```

- 本阶段允许 `reviewer` 暂空，其余规则不变。
- 也可只查指定文件或整个目录：`node _work/gt/blind/check_blind.mjs _work/gt/blind`。
- 预期通过：逐文件打印 `通过：结构与填写规范全部合规。`，汇总行 `校验文件 3 个；错误 0 项；未标注 0 行。`，末行 `校验通过。`，退出码 0。
- 不合格：逐行打印 `ERROR` 与物理行号、原因，退出码非 0；按行号退回标注员修改后重跑。

### 2.5 复核（复核员）

按 `review_sample.csv` 执行：K1 行 100% 全列复核，非 K1 行抽 30%；逐条比对图纸，填 `reviewer`、`reviewed_at` 与复核意见；分歧行提交工艺负责人裁决并留痕。复核员同样不得看 AI 值。

### 2.6 校验 · 阶段二（全量复核）

```bash
node _work/gt/blind/check_blind.mjs
```

- 默认全量模式：`reviewer` 与 `reviewed_at` 必填，日期须为 YYYY-MM-DD 或 ISO8601。
- 校验项：枚举值合法、present 必有值、尺寸行必有数字 `truth_num`、absent / illegible 不得带值、`annotator` / `reviewer` 非空且不含 "AI"、行数与字段键完整。
- 预期输出与退出码同 2.4；任一错误退出码非 0。

### 2.7 合入（GT 管理员）

1. 先备份 `_work/gt/` 顶层三份 CSV 原件，再回填；
2. 按 `(drawing_id, field_key, seq)` 键，把盲标模板的 `presence / truth_value / truth_num / tol_upper / tol_lower / unit / note / annotator / reviewer / reviewed_at` 回填到顶层三份 CSV；
3. 回填后核对行数仍为 42 / 32 / 32，字段键无缺漏、无重复。

### 2.8 跑分

```bash
node _work/gt/score_accuracy.mjs --check
node _work/gt/score_accuracy.mjs
```

- `--check` 校验标注完整性与 AI 字段覆盖；通过后再打分。
- 打分读取顶层三份 CSV 的原始识别值；3 张图只报原始计数（如 38/42），不得用百分比下准确率结论。

## 3. 模板重建与覆盖风险

- 不带参数运行 `make_blind_templates.mjs`：目标文件已存在即跳过，保护已填标注。
- `--force` 仅在目标文件 truth 列全部为空时允许覆盖；一旦目标已有人工填写内容，脚本拒绝覆盖并报错退出，必须先备份或改名。
- 重建只搬结构列，从不读取 `k1/`、`prefill/` 目录，也不把源文件 truth 值写入模板。
- 禁止手工删行、加行或改表头；行数与字段键由 `check_blind.mjs` 对照顶层结构基线核对，不符即报错。

## 4. 抽样复现方式

- 抽样种子：`seed=20261127`；伪随机序列为 mulberry32，洗牌算法为 Fisher-Yates。
- 规则：K1（`is_key=Y`）行 100% 入样；非 K1 行按 `Math.round(0.3n)` 抽取。
- 清单已固化在 `review_sample.csv`，复核以清单为准；如需重算抽样，必须使用同一 seed、同一随机序列与同一洗牌顺序，不得另抽或人工挑行。

## 5. 隔离红线提示

本目录工作期间，禁止打开 `_work/gt/prefill/`、`_work/gt/k1/`、顶层三份 CSV 的 truth 列、系统核对页、`drawing_fields`、`accuracy_result.json` 及任何 AI 识别结果；只看图纸图像与空白模板。一旦看过 AI 值，该行标注作废，须换人重标。
