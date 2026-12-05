# OCR 服务部署（Linux 云主机）

本目录用于把 `services/ocr`（FastAPI + RapidOCR）部署到一台**有公网入口的** Linux 机器上，供 Vercel 生产环境调用。

## 前置条件

- Ubuntu 22.04 / Debian 12 或同类发行版，root 或 sudo
- Python 3.10–3.12（**不要 3.13**，`rapidocr-onnxruntime` 不支持）
- 磁盘 ≥ 1.5 GB（虚拟环境约 770 MB），内存 ≥ 2 GB
- 一个能从公网访问到 8001 的入口（见「公网入口」一节）

## 一键安装

```bash
sudo mkdir -p /opt/ocr-service
sudo cp -r ./* /opt/ocr-service/            # main.py / requirements.txt / 本脚本
sudo bash /opt/ocr-service/install.sh
```

安装脚本做的事：建 venv、装依赖、生成随机 token、写 `/etc/ocr-service.env`、装 systemd 单元并启动。

## 校验

```bash
curl -s http://127.0.0.1:8001/health
# 期望: {"ok":true,"engine":"rapidocr-ppocrv4","pid":...}

# 无 token 应 401
curl -s -o /dev/null -w "%{http_code}\n" -X POST -F "file=@/path/to/a.png" http://127.0.0.1:8001/ocr

# 带 token 应 200
TOKEN=$(sudo grep OCR_SERVICE_TOKEN /etc/ocr-service.env | cut -d= -f2)
curl -s -X POST -H "x-ocr-token: $TOKEN" -F "file=@/path/to/a.png" http://127.0.0.1:8001/ocr | head -c 300
```

## 公网入口

必须由**云厂商的控制台**提供，任选其一：

1. **弹性公网 IP + 安全组**（阿里云 ECS / 腾讯云 CVM / 华为云）：绑定 EIP，安全组入方向放行 `8001/TCP`，来源建议限制为固定 IP 或 0.0.0.0/0 配合 token。
2. **厂商自带端口映射**（AutoDL 的自定义服务、恒源云的端口映射、矩池云）：控制台里把容器端口 8001 映射成形如 `https://xxx.seetacloud.com` 的地址。
3. **自有域名 + Nginx 反代**：在 443 上终止 TLS 后转发到 `127.0.0.1:8001`，得到 `https://ocr.your-domain.com`。Vercel 只接受 https 更稳妥。

拿到地址后，把它写进 Vercel 的生产环境变量：

```bash
OCR_SERVICE_URL=https://<你的公网地址>
OCR_SERVICE_TOKEN=</etc/ocr-service.env 里的值>
ENABLE_UPLOAD=true
```

## 运维

```bash
sudo systemctl status  ocr-service     # 状态
sudo systemctl restart ocr-service     # 重启（模型约 1–2 秒惰性加载）
sudo journalctl -u ocr-service -f      # 日志
```

## 安全

- `/ocr` 必须带 `x-ocr-token`；token 泄漏时改 `/etc/ocr-service.env` 并 `systemctl restart`，同步改 Vercel。
- 服务不连数据库、不落盘保存图纸，只做内存内识别。
- 建议在安全组把来源限制到 Vercel 出口网段，或在 Nginx 加 `limit_req` 防滥用。
