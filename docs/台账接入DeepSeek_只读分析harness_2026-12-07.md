# 台账接入 DeepSeek：只读分析 harness（2026-12-07）

## 一句话

修正台账页顶部多了一个「问台账」输入框。它不是把一段文本丢给模型，而是让 DeepSeek **自己决定查什么**：查台账 → 看结果 → 再决定查什么，最多 4 轮，最后给「结论 + 证据 + 建议 + 这次算不出来的」。

只读、脱敏、每次调用留日志。

## 为什么叫 harness 而不是“接个 API”

项目里原本已经有 DeepSeek 单轮调用（`web/lib/ai/deepseek.ts` 的 `chatJSON`，固定 `response_format: json_object`），只能“一次 prompt 进、一段 JSON 出”。接在台账上会立刻暴露出两个问题：

1. 台账有 4 类互不相干的数据（字段修正、工序修改、规则无法判定、总览计数），一次 prompt 塞不完，模型也不知道该看哪块；
2. 单轮出结论时，没人能核对它是不是自己编的数。

harness 补的就是这两点：**工具**（能自己发查询）+ **循环**（看结果再决定下一步）。护栏靠三件事落实，不靠提示词求它别乱来。

## 三层结构与代码落点

| 层 | 文件 | 作用 |
| --- | --- | --- |
| 工具层 | `web/lib/process/ledger-tools.ts` | 4 个只读工具 + 脱敏函数 `describeDelta` |
| 循环层 | `web/app/api/corrections/analyze/route.ts` | 最多 4 轮，解析 `call`/`final`，逐次写 `ai_logs` |
| 界面层 | `web/components/LedgerAnalyst.tsx` | 提问框 + 「它查了什么」+ 结论/证据/建议/限制 |
| 挂载 | `web/app/corrections/page.tsx` | 台账页顶部渲染 |
| 权限 | `web/middleware.ts` | `^/api/corrections/analyze$` 需 `viewMetrics`（工艺员/审核员/主管可用，销售/访客 403） |

## 四个工具（都只有 select）

| 工具 | 参数 | 返回什么 |
| --- | --- | --- |
| `ledger_overview` | 无 | 字段已复核/被改过/改错率、工序总数与已确认数、`step_edits` 是否可用、规则无法判定总数/已填/模板句、卡状态分布 |
| `field_corrections` | `field_key?`、`limit?`(1–50) | 按字段计数（最近 500 条窗口）+ 样本的变化方向 |
| `step_edits` | `field?`、`limit?` | 同上；表不存在时如实返回「不可用 + 建议执行 005 补丁」 |
| `rule_skips` | 无 | 每条规则 R## 的无法判定数 / 已确认数 / 模板句数 |

## 脱敏规则（为什么给方向不给原值）

`describeDelta(old, new)` 只输出这几类：

- `空 → 有值` / `有值 → 清空` / `值未变（仅复核标记变化）`
- 两端都能转成数字：`数值上调 12%（未附原值）` / `数值下调 40%`
- 文本：`文本改写（4 字 → 7 字，未附原文）`

图号：`图纸#` + sha256 前 8 位；工序：`工序#` + sha256 前 6 位。

设计取舍：模型要判断“尺寸普遍被改小”不需要知道“35 改成 34.6”；但要知道“改了几次、往哪个方向、样本多大”。客户图纸的原文因此不出库、不出日志。

## 护栏

1. **物理只读**：`ledger-tools.ts` 里没有任何 `insert/update/delete`，模型就算输出「帮我改一条」也没有可调用对象。
2. **轮次上限 4**：防跑飞；第 4 轮强制 `final`，仍不收口就报「请把问题问窄一点」。
3. **未知工具不执行**：模型编出的工具名只记一条 transcript，不调库。
4. **JSON 容错但严格**：`extractJson()` 会剥 ```json 包裹与前后说明文字，剥完还解析不了就中止并报错，不猜内容。
5. **证据强制**：`final.answer` 要求 `evidence[{claim, basis}]`，界面把 `basis`（工具名 + 关键数字）就贴在结论旁。
6. **样本门槛写进 prompt**：样本 < 5 必须在结论里出现「样本不足」。
7. **审计**：每次模型调用写一行 `ai_logs`（`task='judge'`，含 token、耗时、成本、`: 请求与响应片段`）。

## 实测（生产库真实数据）

**用例一**：`dimension 这类字段被改的方向是什么？样本够不够下结论？`

- 调用：第 1 轮 `field_corrections({"field_key":"dimension","limit":50})` → `ok=true rows=0`
- 用时 9.1 秒，结论：`dimension 字段在最近 500 条修正里没有取到任何记录，样本量为 0，无法判断改动方向，样本不足，不能下结论`
- 说明：`v_field_accuracy` 里 `corrected=0`，模型没有硬编“改小/改大”的故事；`limits` 里写明“图号为哈希且无样本，不能判断客户层面集中性”。

**用例二**：`现在台账里最该先修的是什么？先看总览，再看规则和工序修改，最后排序。`

- 调用链：`ledger_overview` → `rule_skips` → `step_edits(limit=50)`，3 轮，19.0 秒
- 结论里可对账的数字：**478 条工序修改（`unit_time_min` 248 + `setup_time_min` 230）、覆盖 244 道工序**；**145/320 条规则理由为模板句**
- 它给的排序：① 工序工时修改缺原值依据 ② 规则模板句理由 ③ 3 道无依据工序（明确标“样本不足，仅值得复查”）

**成本实测**：单轮 `\$0.0002–0.0014`，一次三轮回合约 `\$0.002`。

## 修正记录：1000 行的静默截断（本次上线后自查发现）

首版 `ledger_overview` 用 `db.from('drawing_fields').select(...).limit(20000)` 再数数组长度。Supabase/PostgREST 单次请求最多返回 **1000 行**，`limit(20000)` 不会报错，只会**安静地只给 1000 行**，于是“字段已复核 1415、被改过 0”被读成了“已复核 1000、被改过 0”；`改错率 0/1000` 看起来也很正常，靠肉眼对不出来。

直连生产库核对（`count(*)` 与 `review_status='confirmed'` 计数）：

| 指标 | 库中真值 | 首版 harness 读到 |
| --- | --- | --- |
| `drawing_fields` 总数 | 1415 | 未输出 |
| 已复核（confirmed/corrected） | 1415 | **1000** |
| 被改过（corrected） | 0 | 0 |
| `process_steps` | 712 | 712（未触顶，恰好对） |
| `step_edits` | 478 | 478（未触顶，恰好对） |

修法：

1. 计数一律走 `count: 'exact', head: true`（`countExact()`），不再“取一页数长度”；
2. 需要逐行聚合的（`step_edits` 按字段、卡状态分布、规则明细）走 `fetchAll()`：每页 1000 条、上限 8000 条，**触顶就把 `truncated` 标出来**，返回里带一句「以下统计触到取数上限，不是全量」；
3. 总览新增 `字段.总数` 与 `字段.口径` 两条，明确“改错率 = 被改过 / 已复核”，避免再被读成“全部字段”。

教训（已写进代码注释）：**“查得到”不等于“查得全”**。任何用数组长度当计数的写法，在 Supabase 上都要先问一句“是不是正好 1000”。

## 修正记录：第二轮 JSON 解析失败就整段作废

上线后第一次线上复跑，第 1 轮查到总览、第 2 轮模型输出没被解析成 JSON，界面直接显示「模型返回的不是 JSON，已中止本轮」——**查到的证据全丢了，用户只看到一条报错**。原因有两层：

- `max_tokens` 只有 1600，而总览返回里带按字段计数，模型写 `final` 时容易被截断成半个 JSON；
- 解析失败后直接 `break`，没有任何补救。

修法：

1. `max_tokens` 1600 → **2400**，并在 system prompt 里加上篇幅硬上限（summary ≤ 3 句、evidence ≤ 4 条、每条 ≤ 45 字）；
2. `chatJSON()` 增加 `finishReason`（`stop` / `length`），写进 `ai_logs.request.finishReason`，事后能区分“模型说完了”还是“被截断”；
3. 解析失败不再作废，**先用它自己的输出要求重写一次严格 JSON**（temperature 0、同样带工具表），并额外写一行 `ai_logs`（`repair: true`）；两次都不行才报错，且报错里保留已查步骤。

线上复跑验证（`/corrections`，问「这份台账现在最该改什么？依据是什么？」）：

| 轮次 | 工具 | 返回 |
| --- | --- | --- |
| 1 | `ledger_overview` | 1 行（含 1415 字段全量计数） |
| 2 | 第 1 次输出不可解析 → **repair 重写成功** → `rule_skips` | 5 行 |
| 3 | `step_edits(limit=20)` | 478 行 |
| 4 | 收口 `final`（`finish_reason=stop`） | — |

`ai_logs` 对应 5 条 `judge` 记录（含 1 条 `repair: true`），整次问答合计 **\$0.0021**。结论引用 **1415 个字段全部已复核、被改过 0；478 条修改覆盖 244 道工序；320 条理由中 145 条模板句**，与库内 `count` 一致。

## 怎么用

工艺员/审核员/主管登录 → 顶栏「修正台账」→ 顶部输入框提问，回车。

问得越窄结论越硬：

- `dimension 被改的方向是什么`
- `哪条规则的“无法判定”理由最不可用`
- `工时修改有没有异常幅度`
- `step_edits 到底能不能用，不能用的话缺什么`

## 已知限制（不要把这些当结论）

1. **没有识别准确率**：台账里没有真值对齐结果，harness 也拿不到；问“识别准不准”它只能答“不可算”。
2. **窗口截断**：字段修正与工序修改各只取最近 500 条，超过的部分看不到（返回里带了说明）。
3. **工时是否正确无法判断**：只有变化方向，没有原值与工艺依据。
4. **模板句比例只能统计，不能判断谁真的核过图**。
5. **`step_edits` 依赖 005 补丁**：表不存在时“工序修改率”和工序修改明细都不可用。

## 部署与版本

- 代码：`web/lib/process/ledger-tools.ts`、`web/app/api/corrections/analyze/route.ts`、`web/components/LedgerAnalyst.tsx`、`web/app/corrections/page.tsx`、`web/middleware.ts`
- 本地构建：`NODE_OPTIONS=--max-old-space-size=3072 npm run build` 通过
- 已部署生产：`drawing-to-process-card-k5jbqseeh-kuai6.vercel.app`（首版）→ `drawing-to-process-card-j6yes6uw0-kuai6.vercel.app`（计数修正 + JSON 自修版），国内入口 `drawing-card-proxy.pages.dev` 已验证面板存在并跑通
- 线上实测（`/corrections` 页，问「这份台账现在最该改什么？依据是什么？」）：3 轮取数 + 1 轮收口，结论引用 **1415 个字段全量复核、被改过 0 / 478 条修改覆盖 244 道工序 / 320 条规则理由中 145 条模板句**，与库内 `count` 一致
- 自测脚本：`_work/test-ledger-harness.mjs`（登录 → 提问 → 打印每轮工具与结论），口令走环境变量 `PCS_PW`
