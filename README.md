# AI 客户图纸识别与工序卡草稿生成

工艺员上传客户图纸（PDF/图片）→ 系统抽取字段 → 生成工序卡草稿 → 工艺员逐项核对并确认 → 规则校验 → 三级签审 → 锁定与导出。

**AI 只出草稿，任何工序参数未经人工确认都不能提交、不能下发。**

## 目录结构

```
.
├─ db/                     数据库脚本（按编号顺序执行）
│  ├─ 001_init.sql         建表 + 视图 + 相似卡检索函数
│  ├─ 002_patch_tolerance_signoff.sql
│  ├─ 003_patch_embedding_provider.sql
│  ├─ 004_patch_signoff_cycle.sql
│  └─ 005_patch_step_edits.sql   工序修改留痕
├─ web/                    Next.js 14 应用（App Router）
│  ├─ app/                 页面与 API 路由
│  ├─ components/          上传、核对、工序表、签审、规则确认等组件
│  ├─ lib/ai/              DeepSeek、OCR、embedding、AI 日志
│  ├─ lib/process/         规则引擎、生成、检索、签审、校验、反馈
│  └─ .env.example         环境变量模板
├─ services/ocr/           RapidOCR FastAPI 服务（PP-OCR 模型）
├─ _work/                  联调与验收脚本、结果文件
└─ docs/                   D1 本体、D2 场景蓝图、D3 智能体蓝图、蓝图可视化.html、交付说明、GT 盲标作业单
```

> 接手/换机器先看：`docs/资产归档_下次怎么操作_2026-12-12.md`（资产地图、环境选择、部署与推库命令、验收判据）；部署与库变更细节见 `docs/运维手册_部署与数据库_2026-12-12.md`。

## 前置条件

- Node.js 20+
- Python 3.11（OCR 服务）
- Supabase 项目（Postgres + Storage + pgvector）
- DeepSeek API Key
- 阿里百炼 embedding Key（1024 维）

## 启动步骤

### 1. 数据库

在 Supabase SQL Editor 按顺序执行：

```
db/001_init.sql
db/002_patch_tolerance_signoff.sql
db/003_patch_embedding_provider.sql
db/004_patch_signoff_cycle.sql
db/005_patch_step_edits.sql
```

> 已执行过的补丁可重复执行；005 未执行时系统仍可运行，但工序修改不会留痕。

在 Storage 中创建两个**私有**桶：

- `drawings`（图纸原件）
- `exports`（导出归档，按需）

### 2. 环境变量

```bash
cd web
cp .env.example .env.local
```

填写 `.env.local` 中的真实值。**不要把真实 key 写回 `.env.example`，也不要提交 `.env.local`。**

### 3. OCR 服务

```bash
cd services/ocr
python -m pip install -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple
uvicorn main:app --host 127.0.0.1 --port 8001
```

健康检查：`GET http://127.0.0.1:8001/health`

### 4. Web 应用

```bash
cd web
npm install
npm run dev
```

打开 `http://localhost:3000`。

验收/演示建议用生产模式（Windows 下开发服务器在并发编译多个路由时偶发 `Cannot find module './vendor-chunks/...'`）：

```bash
cd web
npm run build
npm start
```

若开发模式出现上述报错：先停掉 dev 进程，删除 `web/.next`，再重新 `npm run dev`。

### 5. 内网演示发布

演示/评审用一条命令启动（OCR + 生产模式 Web，监听 `0.0.0.0:3000`）：

```powershell
powershell -ExecutionPolicy Bypass -File .\start-demo.ps1
```

- 首次运行若 `web/.env.local` 没有 `ACCESS_PASSWORD`，脚本会生成随机口令并打印；浏览器弹窗用户名任意、密码填该口令。
- 同网段其他电脑访问 `http://<本机内网IP>:3000`；首次可能弹 Windows 防火墙授权，选择“允许”。
- 脚本会自动构建（已有 `.next` 则跳过）、复用已在运行的 OCR 服务；关闭窗口即停止。

公网发布不在当前范围内：OCR 是本地常驻 Python 服务，且没有真实账号体系（`DEMO_USER` 固定）。若必须公网演示，设 `ENABLE_UPLOAD=false` 关闭上传识别，只开放查看、核对、签审、导出。

## 使用流程

1. `/upload` 上传图纸，等待解析完成。
2. `/drawings/[id]/review` 核对字段：低置信度标红/标黄；空值必须点“图上无此项”。
3. 生成工序卡草稿；在 `/drawings/[id]/card` 逐道确认或修改工序。
4. 运行规则校验；对“无法判定”逐项填写理由并确认。
5. 提交 → 审核 → 批准（三级角色不能是同一人）。
6. 锁定后导出 Excel（原生 `.xlsx`）/ CSV，或打印/另存 PDF。
7. `/drawings/[id]/clarify` 生成客户澄清清单；`/corrections` 查看修正台账。

## 验收脚本

```bash
node _work/test_step5.mjs          # 3 张样图端到端（会消耗模型调用）
node _work/test_step7.mjs          # 签审与改版 29 项
node _work/test_step8.mjs          # 导出与打印 16 项
node _work/test_trust.mjs          # SKIP 确认闭环 14 项
node _work/test_feedback.mjs       # 修正台账/澄清清单/工序留痕 10 项
node _work/test_xlsx.mjs           # 导出 Excel/CSV 14 项（含哈希校验与工作表结构）
node _work/evidence_step5.mjs      # 采集第 5 步证据快照（只读，输出 _work/evidence_step5.json）
node _work/probe_model.mjs         # 探测实际返回的模型名与时延吞吐（只读，不写库）
node _work/gt/score_accuracy.mjs --check   # 准确率标注模板完整性检查
node _work/gt/score_accuracy.mjs           # 输出 K1/全字段/漏检/编造四项指标
node _work/gt/compare_k1.mjs               # 预填与 K1 复核的分歧比对（只读）
```

样图联调后可用 `node _work/test_step5.mjs --revert-only` 还原为未核对状态。

> 盲标分工、字段口径、K1 复核与抽检规则见 `docs/GT盲标作业单.md`。

> 导出接口：`GET /api/cards/{id}/export?format=csv|xlsx`。xlsx 含 4 个工作表（工序卡 / 规则校验 / 签审记录 / 图纸字段）；两种格式都要求卡已锁定，并在导出前重算 `lock_hash` 比对，不一致直接 409。
> 另：3 张 `seed-history` 历史卡的锁定哈希曾与 `computeLockHash` 口径不一致，已按规范重算修复（修复前/后值见 `_work/history_hash_repair.json`）；真实签审卡不受影响。

## 已知边界

- OCR 使用 RapidOCR（PP-OCR 模型）替代 PaddleOCR；标题栏多模态补识尚未实现。
- PDF 为浏览器打印/另存，未做服务端原生 PDF 生成；Excel/CSV 已是原生导出。
- 订单、BOM、工单、报价只在本体文档中提议，未实现。
- 签审人为手输，未接 SSO，不能作为法律签字。
- 相似历史卡检索已实现：向量召回线 0.45（高≥0.75 / 中≥0.55 / 低<0.55）。3 张样图均能命中 2–3 张历史卡；低相似卡只参考工序顺序，参数一律不继承并写告警。要得到"中/高相似"参考，仍需补同族历史卡。
- R01–R18 尚未由工艺/质检负责人逐条签认。

## 安全提醒

- `.env.local` 与任何 `.env*.bak` 都含真实密钥，已被 `.gitignore` 忽略；如曾外发或提交，请立即轮换 DeepSeek 与百炼 Key。
- 生产环境不要把 service_role key 暴露到浏览器。
