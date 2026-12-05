# Vercel 公网演示版部署备忘（只读演示 · 隔离测试库）

> 部署目标：把 `web/` 按 Vercel CLI 直传发布到公网；连隔离测试库 `system-3-2-test`；
> 关闭上传/OCR 识别；Basic Auth 口令门禁。**不接生产库 system-3-2。**

## 0. 已完成的前置

- 测试库 `kkjcrhhxpqixwcdqtuqi` 已 Healthy；8 张表 + 视图 + RLS + service_role GRANT 就位。
- 已灌：18 条规则；3 张 locked 历史卡（DWG-001 法兰盘 9 道 / DWG-002 轴套 8 道 / DWG-003 连接板 7 道，共 24 步），向量 1024 维。
- Storage 私有桶：`drawings`、`exports`（public=false）。
- 本地 `next build` 通过；middleware（Basic Auth）与上传/识别开关已就位。

## 1. 部署参数

- Root directory：`web/`（CLI 在 `web` 目录执行）。
- 框架：Next.js 14.2.15，Vercel 自动识别，构建命令 `next build`，输出 `.next`。
- 不建 Git 仓库，CLI 直传。

## 2. 云端环境变量（Environment = Production）

值来源：测试库凭证取 `web/.env.test.local`；模型/阈值复用 `web/.env.local` 的只读配置。**明文不要抄进本备忘、不要进 git。**

### 2.1 Supabase（测试库，必配）

| 变量 | 来源 | 说明 |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | `.env.test.local` | 测试库 URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `.env.test.local` | 本项目服务端读写，前端不直连；照配备用 |
| `SUPABASE_SERVICE_ROLE_KEY` | `.env.test.local` | 服务端全表权限，仅后端持有 |
| `SUPABASE_BUCKET_DRAWINGS` | `drawings` | 私有桶 |
| `SUPABASE_BUCKET_EXPORTS` | `exports` | 私有桶 |
| `SIGNED_URL_TTL` | `28800` | 签名 URL 有效期（秒） |

### 2.2 门禁与开关（必配）

| 变量 | 值 | 说明 |
|---|---|---|
| `ENABLE_UPLOAD` | `false` | 公网版关闭上传与识别，前端隐藏入口，相关 API 返回 503 |
| `ACCESS_PASSWORD` | 待用户确认 | Basic Auth 密码；为空则不门禁，公网必须设置 |

### 2.3 模型（后端持有；只读演示不主动生成，配好避免详情/相似检索报错）

| 变量 | 来源 `.env.local` |
|---|---|
| `DEEPSEEK_API_KEY` | 复用（后端，不下发浏览器） |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` |
| `DEEPSEEK_MODEL` | `deepseek-chat` |
| `DEEPSEEK_TEMPERATURE_EXTRACT` | `0` |
| `DEEPSEEK_TEMPERATURE_GENERATE` | `0.2` |
| `DEEPSEEK_TIMEOUT_MS` | `60000` |
| `EMBEDDING_BASE_URL` | `https://dashscope.aliyuncs.com/compatible-mode/v1` |
| `EMBEDDING_API_KEY` | 复用（后端） |
| `EMBEDDING_MODEL` | `text-embedding-v4` |
| `EMBEDDING_DIM` | `1024` |

### 2.4 业务阈值（可用默认值，建议显式配上）

| 变量 | 值 |
|---|---|
| `CONF_AUTO` | `0.90` |
| `CONF_YELLOW` | `0.70` |
| `SIMILAR_CARDS_TOPN` | `3` |
| `SIMILAR_MIN_SIMILARITY` | `0.75` |
| `SIMILAR_RECALL_MIN` | `0.45` |
| `SIMILAR_MID_SIMILARITY` | `0.55` |

### 2.5 不上云 / 不配

- `OCR_SERVICE_URL`、`OCR_SERVICE_TOKEN`、`OCR_MAX_PAGES`、`OCR_TIMEOUT_MS`：OCR 是本地常驻 Python，云端不可达；`ENABLE_UPLOAD=false` 已封上传识别。
- `APP_BASE_URL`、`DEMO_USER`：本地/演示默认即可。

## 3. CLI 步骤（登录后执行）

```powershell
cd "<项目根>\web"

# 1. 登录（二选一）
npx vercel login                 # 交互式：浏览器授权
# 或提供 Access Token 后：
# $env:VERCEL_TOKEN="<token>"; npx vercel whoami

# 2. 关联/新建项目（按提示选；root 已是 web）
npx vercel link

# 3. 逐个写入 Production 环境变量（值从本地 env 文件复制，勿外发）
#    npx vercel env add <NAME> --environment production

# 4. 生产部署
npx vercel --prod
```

## 4. 上线后验收

1. 未带口令访问首页 → 应弹 Basic Auth（401）。
2. 输入 `ACCESS_PASSWORD` 后进入；首页可见 3 张 locked 历史卡。
3. 图纸详情/工序卡/签审只读可看；导航与首页**无**「上传图纸」入口。
4. 直接访问 `/api/upload`、`/api/drawings/<id>/parse` → 503「演示版未开放」。
5. 数据库侧复查：`process_cards=3`、`process_steps=24`，无新增上传图纸。

## 5. 待用户确认项

- Vercel 登录方式：交互式浏览器授权，还是提供 Access Token。
- `ACCESS_PASSWORD` 取值：复用现有口令 / 新生成随机口令 / 用户自定。
