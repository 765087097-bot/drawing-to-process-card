# Vercel 公网演示版部署记录（2026-11-25）

> 只读演示 · 隔离测试库 `system-3-2-test`（ref `kkjcrhhxpqixwcdqtuqi`）；**未接生产库 `system-3-2`**。
> 本文件只记录分组与验收结论，不存明文密钥、Token、门禁口令；敏感值均在 Vercel 云端 Secret / 本地 env 文件中。

## 1. 部署产物

- Vercel 项目：`kuai6/drawing-to-process-card`
- 生产域名（别名）：`https://drawing-to-process-card.vercel.app`
- 本次部署快照：`https://drawing-to-process-card-q7tcirake-kuai6.vercel.app`
- 框架：Next.js 14.2.15；CLI 直传，未建 Git 仓库；Root directory = `web/`
- 构建：云端 iad1，7/7 静态页，Middleware 26.6 kB，Build Completed 无报错。

## 2. 云端 Production 环境变量（共 23 个）

### 2.1 测试库（来源 `web/.env.test.local`）
- `NEXT_PUBLIC_SUPABASE_URL`（Config）
- `SUPABASE_SERVICE_ROLE_KEY`（Secret）
- `SUPABASE_BUCKET_DRAWINGS=drawings`
- `SUPABASE_BUCKET_EXPORTS=exports`
- `SIGNED_URL_TTL=28800`
- `ENABLE_UPLOAD=false`

> `NEXT_PUBLIC_SUPABASE_ANON_KEY` **未上云**：源码（`lib/supabase/server.ts`）全程只用 URL + service_role，未引用 anon key；避免其被内联进浏览器包。

### 2.2 门禁
- `ACCESS_PASSWORD`（Secret，本次新生成随机口令，与本地 `.env.local` 原口令隔离；明文不在本文件）

### 2.3 模型 / 阈值（来源 `web/.env.local`，后端持有）
- DeepSeek：`DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL` / `DEEPSEEK_MODEL` / `DEEPSEEK_TEMPERATURE_EXTRACT` / `DEEPSEEK_TEMPERATURE_GENERATE` / `DEEPSEEK_TIMEOUT_MS`
- Embedding：`EMBEDDING_BASE_URL` / `EMBEDDING_API_KEY` / `EMBEDDING_MODEL` / `EMBEDDING_DIM=1024`
- 阈值：`CONF_AUTO=0.90` / `CONF_YELLOW=0.70` / `SIMILAR_CARDS_TOPN=3` / `SIMILAR_MIN_SIMILARITY=0.75` / `SIMILAR_RECALL_MIN=0.45` / `SIMILAR_MID_SIMILARITY=0.55`

### 2.4 未上云
- `OCR_SERVICE_URL` / `OCR_SERVICE_TOKEN` / `OCR_MAX_PAGES` / `OCR_TIMEOUT_MS`（本地常驻 Python，云端不可达；`ENABLE_UPLOAD=false` 已封上传识别）
- `DB_PASSWORD`（云端走 REST，不需要直连密码）
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`（见 2.1 说明）、`APP_BASE_URL`、`DEMO_USER`

## 3. 上线验收（全部通过）

1. 无凭据访问首页 → `401`，`WWW-Authenticate: Basic realm="process-card-demo"`。
2. 带 Basic Auth 口令访问 → `200`，工作台列出 3 张历史卡：DWG-001 法兰盘 / DWG-002 轴套 / DWG-003 连接板，状态「已确认」。
3. 首页与工序卡详情页均**无**「上传图纸」入口（无 `/upload` 链接）。
4. `POST /api/upload` → `503 演示版未开放上传与识别，仅可查看已入库图纸`；
   `POST /api/drawings/<id>/parse` → `503 演示版未开放识别，OCR/抽取仅在本地环境可用`。
5. 测试库计数：`drawings=3`、`process_cards=3`、`process_steps=24`、`card_signoffs=0`、`ai_logs=0`、`step_edits=0`；无新增上传图纸。
6. 抽查 DWG-001 工序卡详情页 → `200`，9 道工序、三级签审 ✓、已锁定，只读可看。

## 4. 访问与运维注意

- `vercel.app` 域名在国内直连可能不稳定；本机 CLI 与探测均经本地代理 `127.0.0.1:7897`。演示访问若打不开，先挂代理；长期对外可再绑自定义域名。
- CLI 每次新开 shell 需带代理与 Token：
  ```powershell
  $env:HTTP_PROXY="http://127.0.0.1:7897"
  $env:HTTPS_PROXY="http://127.0.0.1:7897"
  $env:VERCEL_TOKEN="<云端 Access Token，不入库>"
  cd "<项目根>\web"
  npx vercel --prod --yes
  ```
- 演示结束后可在 Vercel 后台删除本项目，或轮换 `ACCESS_PASSWORD` / Access Token。
- 本地 `.env.local`（生产库配置、原口令）未随部署改动。

## 5. 并行未决（人工主导）

- `_work/gt/` 3 份 GT CSV 共 96 行待人工盲标复核；完成后跑 `_work/gt/score_accuracy.mjs` 出准确率报告。
