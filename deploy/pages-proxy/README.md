# pages-proxy —— Vercel 站点的国内可访问入口

Cloudflare Pages 项目 `drawing-card-proxy` 的部署源。只做一件事：把 `*.pages.dev` 的请求原样转发到 Vercel 生产站，绕开 `*.vercel.app` 在国内被 SNI 阻断的问题。

- 线上：https://drawing-card-proxy.pages.dev
- 上游：https://drawing-to-process-card.vercel.app
- 运行手册：`docs/部署_Cloudflare_Pages_反代_2026-12-05.md`

## 结构

```
pages-proxy/
├── dist/
│   ├── _worker.js     # 反代逻辑（Pages 高级模式，接管全部请求）
│   └── index.html     # 占位，缺了 wrangler 会判空目录报错
└── package.json       # 只为本地装 wrangler，运行时不用
```

## 部署

```powershell
$env:CLOUDFLARE_API_TOKEN = "<Account · Cloudflare Pages · Edit>"
$env:CLOUDFLARE_ACCOUNT_ID = "d4c492f8a56cd6da74aea9ee02f2322b"
npx wrangler pages deploy dist --project-name drawing-card-proxy --branch main --commit-dirty=true
```

业务代码改动**不需要**重新部署这里，照旧 `vc.cmd deploy` 即可，入口自动指向新版本。

## 注意

- 不要用 `wrangler login`，OAuth 回调 60 秒过期，实测不稳；用 API Token。
- 响应头里的 `*.vercel.app` 必须改写成 `pages.dev`，否则登录后的 302 会把浏览器送去被墙地址。
- `node_modules/` 不入库（见 `.gitignore`）。
