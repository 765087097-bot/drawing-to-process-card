# 部署运行手册：Cloudflare Pages 反向代理入口

> 建立日期：2026-12-05
> 线上地址：**https://drawing-card-proxy.pages.dev**
> 一句话：浏览器 → Cloudflare Pages（Worker 反代）→ Vercel 生产站。解决 `*.vercel.app` 在国内被 SNI 阻断的问题。

---

## 1. 为什么是这个方案

| 事实 | 证据 |
|---|---|
| 应用本身正常 | 走代理访问 Vercel 全通；`/login` 200、卡页 200 |
| Vercel 的 IP 通 | 同 IP 换 SNI 为 `vercel.com` → **200 / 0.40 s** |
| `*.vercel.app` 被拦 | 直连 **000 / 0.07 s 秒断**，非超时 |
| 自有/新域名的站能开 | `cal.com` 200/1.95s、`supabase.com` 200/4.36s、`linear.app` 200/6.00s |
| `*.pages.dev` 未被拦 | 握手完成 403、真实站点 200 / 1.37 s |
| 免费域名族多数被拦 | duckdns / dynv6 / no-ip / ddns.net / mooo / workers.dev 全部 000 |
| 云主机没有公网入口 | `9.182.90.209:8099` 从外网 8 s 超时；默认路由 `169.254.112.1`（NAT） |

结论：不需要改应用、不需要买域名、不需要服务器，只需一个「没被墙的域名」指向「能访问 Vercel 的转发器」。`pages.dev` 正好满足。

完整排查过程见 `部署可达性尝试归档_2026-12-05.md`。

---

## 2. 组件清单

| 组件 | 值 |
|---|---|
| Cloudflare 账号 | `765087097@qq.com`（GitHub 登录） |
| Account ID | `d4c492f8a56cd6da74aea9ee02f2322b` |
| Pages 项目 | `drawing-card-proxy` |
| 生产域名 | `drawing-card-proxy.pages.dev` |
| 上游源站 | `https://drawing-to-process-card.vercel.app` |
| Worker 源文件 | `deploy/pages-proxy/dist/_worker.js` |
| 部署产物目录 | `deploy/pages-proxy/dist/` |

---

## 3. Worker 做什么（三个关键点）

1. **转发**：用 `fetch(源站 + pathname + search)` 把请求原样送给 Vercel，`redirect: 'manual'` 防止跟随到被墙地址。
2. **改 Host**：把 `host` 头强制设成 Vercel 域名，否则 Vercel 认不出是哪个项目。
3. **改写上游域名**：响应头里的 `location` / `link` 若含 `*.vercel.app`，替换成当前 `pages.dev` 源。**这一步不做，登录后的 302 会把浏览器直接送去被墙地址，页面白屏。**

Cookie 不用特殊处理：应用没设置 `Domain` 属性，落在 `pages.dev` 上自然同源。

---

## 4. 改代码后怎么更新（两条线，别混）

| 场景 | 操作 |
|---|---|
| **业务代码改了**（页面、接口、工时、签审） | 照旧 `vc.cmd deploy --prod`，入口不用动，Pages 自动转到新部署 |
| **反代逻辑改了**（极少） | 改 `deploy/pages-proxy/dist/_worker.js`，重新部署 Pages（见 §5） |

---

## 5. 重新部署反代

前置：需要一个 Cloudflare API Token（**Account · Cloudflare Pages · Edit**），只放在本机环境变量里，不要提交到仓库。

```powershell
$env:CLOUDFLARE_API_TOKEN = "<token>"
$env:CLOUDFLARE_ACCOUNT_ID = "d4c492f8a56cd6da74aea9ee02f2322b"
cd "C:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation\deploy\pages-proxy"

# 首次才需要建项目
npx wrangler pages project create drawing-card-proxy --production-branch main

# 每次部署
npx wrangler pages deploy dist --project-name drawing-card-proxy --branch main --commit-dirty=true
```

**注意**：`dist\` 里除 `_worker.js` 外必须至少有 `index.html` 占位，否则 wrangler 判为空目录直接报错。

Token 获取路径：Cloudflare 面板 → My Profile → API Tokens → Create Token → Create Custom Token →
Token name `pages-deploy`；Permissions：`Account · Cloudflare Pages · Edit`；Account Resources：Include 本账号；不设过期。

> ⚠️ 不要用 `wrangler login`（OAuth）：它依赖 `localhost:8976` 回调，60 秒过期，浏览器慢一步就失败，本轮实测反复失败。API Token 才是稳定路径。

---

## 6. 验证清单（每次部署后跑）

```powershell
$base = "https://drawing-card-proxy.pages.dev"
foreach($p in @("/login","/")){
  $r = curl.exe -s -o NUL --noproxy "*" --max-time 25 -w "%{http_code} %{time_total}s" ($base + $p)
  "$p => $r"
}
# 期望：/login 200；/ 为 307 且 Location 是 pages.dev 自己
```

登录 + 卡页（更严格）：

```powershell
$jar = "$env:TEMP\ck.txt"
curl.exe -s -o NUL --noproxy "*" -c $jar -b $jar -X POST "$base/api/auth/login" `
  --data-urlencode "id=engineer" --data-urlencode "password=<口令>" --data-urlencode "next=/"
curl.exe -s -o NUL --noproxy "*" -b $jar -w "card => %{http_code}`n" `
  "$base/drawings/1afcbf95-7800-43b6-8c0e-c42779bb8081/card"
# 期望：登录 303，卡页 200，且正文包含 2340-0039 与 R01~R20
```

2026-12-05 首次上线实测：`/login` 200/1.25 s；`/` 307；登录 303；工作台 200/3.47 s；卡页 200/3.45 s/79,590 B；CSS 200。

---

## 7. 故障排查表

| 现象 | 病因 | 处理 |
|---|---|---|
| 浏览器全站打不开，连 bing 都打不开 | 系统代理开着但节点已失效（浏览器全走死端口） | 关掉 Clash 系统代理或换节点；用 `curl.exe --noproxy "*"` 判断网络本身是否正常 |
| `/login` 502 | Worker 连不上 Vercel | 查 Vercel 部署是否健康；看 Worker 返回的 `上游不可达：...` 文本 |
| 能打开但登录后白屏 | 上游 302 的 `location` 没被改写 | 检查 `_worker.js` 里 `location` 替换逻辑是否生效 |
| 静态资源 404 | `_next` 路径被吞 | 确认转发用了 `pathname + search`，未做任何路径重写 |
| 部署报「空目录」 | `dist` 里只有 `_worker.js` | 放一个 `index.html` 占位 |
| 面板 `dash.cloudflare.com` 打不开 | 该域名在部分网络下会被重置 | 换网络、或关代理后重试；创建 token 时优先用能打开的浏览器 |

---

## 8. 以后想换成自己的域名

两种都行，Worker 不用改：

1. **绑到 Pages**：Cloudflare Pages → 项目 → Custom domains → 加域名 → 按提示加 CNAME；证书自动。
2. **绑到 Vercel**（不经过 Pages，最快）：`vc domains add <域名> drawing-to-process-card` → 加 A `216.198.79.1` 或 CNAME `cname.vercel-dns.com` → `vc domains verify` → `vc certs issue`。

选域名要点：别用 DDNS 系（duckdns / no-ip / ddns.net / dynv6），全部实测被墙；`.cn` ¥30/首年、`.com` ¥85/首年后最稳。

---

## 9. 限制与风险

- 首字节 1.2–4 s：多了一跳 Cloudflare→Vercel，功能不受影响，观感偏慢。
- 免费额度：Pages 请求数、Worker 调用数都有免费上限，日常演示远够；量大再评估。
- 依赖 Cloudflare 与 Vercel 两侧同时可用；任一侧故障入口都不可用。
- `pages.dev` 目前未被拦，但不能保证永远不被拦——真出问题按 §8 换自有域名即可，反代代码可原样搬走。

---

## 10. 安全

- 反代不缓存、不改业务逻辑，不做任何鉴权旁路：登录仍由应用自己的 `middleware.ts` 与 `lib/auth/roles.ts` 把关。
- 不转发 `cf-connecting-ip` 等 Cloudflare 私有头，避免上游误判来源。
- API Token 只在部署时使用，不写进仓库、不写进文档；本轮部署结束后已删除本机临时文件。
