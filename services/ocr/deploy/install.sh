#!/usr/bin/env bash
# OCR 服务安装脚本（Ubuntu 22.04 / Debian 12）
# 用法: sudo bash install.sh
set -euo pipefail

APP_DIR=/opt/ocr-service
VENV="$APP_DIR/.venv"
ENV_FILE=/etc/ocr-service.env
SERVICE=/etc/systemd/system/ocr-service.service
# 监听端口：普通云服务器（EIP + 安全组）用 8001；
# 恒源云这类只转发固定端口的平台必须用 8080，安装时传 OCR_PORT=8080
PORT="${OCR_PORT:-8001}"

echo "==> 检查 Python"
PY=$(command -v python3.12 || command -v python3.11 || command -v python3.10 || true)
if [ -z "$PY" ]; then
  echo "!! 未找到 python3.10-3.12，请先安装（apt install python3.12 python3.12-venv）"
  exit 1
fi
"$PY" -c 'import sys; assert sys.version_info[:2] <= (3,12), "需要 <=3.12（rapidocr 不支持 3.13）"'
echo "    使用 $PY"

echo "==> 创建虚拟环境"
"$PY" -m venv "$VENV"
"$VENV/bin/pip" install -q --upgrade pip

echo "==> 安装依赖（约 770 MB，几分钟）"
"$VENV/bin/pip" install -q -r "$APP_DIR/requirements.txt"

echo "==> 生成访问令牌"
if [ ! -f "$ENV_FILE" ]; then
  TOKEN=$(openssl rand -hex 24 2>/dev/null || "$VENV/bin/python" -c "import secrets;print(secrets.token_hex(24))")
  cat > "$ENV_FILE" <<EOF
OCR_SERVICE_TOKEN=$TOKEN
PYTHONUNBUFFERED=1
EOF
  chmod 600 "$ENV_FILE"
  echo "    已写入 $ENV_FILE（六位内的 token 请复制到 Vercel 的 OCR_SERVICE_TOKEN）"
else
  echo "    $ENV_FILE 已存在，保留原有 token"
fi

echo "==> 安装 systemd 单元"
cat > "$SERVICE" <<EOF
[Unit]
Description=Drawing OCR Service (FastAPI + RapidOCR)
After=network.target

[Service]
Type=simple
EnvironmentFile=$ENV_FILE
WorkingDirectory=$APP_DIR
ExecStart=$VENV/bin/python -m uvicorn main:app --host 0.0.0.0 --port $PORT
Restart=always
RestartSec=3
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now ocr-service

echo "==> 等待启动"
for i in $(seq 1 20); do
  if curl -s --max-time 3 http://127.0.0.1:$PORT/health >/dev/null; then break; fi
  sleep 1
done

echo "==> 健康检查"
curl -s http://127.0.0.1:$PORT/health || { echo "!! 启动失败，查看: journalctl -u ocr-service -n 50"; exit 1; }
echo
echo "完成。token: $(grep OCR_SERVICE_TOKEN "$ENV_FILE" | cut -d= -f2)"
echo "下一步：在云厂商控制台把 $PORT 映射成公网地址，然后写入 Vercel 的 OCR_SERVICE_URL。"
