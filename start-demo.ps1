<#
  内网演示一键启动：OCR（127.0.0.1:8001）+ Next.js 生产服务（0.0.0.0:3000）

  用法：
    powershell -ExecutionPolicy Bypass -File .\start-demo.ps1
    powershell -ExecutionPolicy Bypass -File .\start-demo.ps1 -Rebuild   # 强制重新构建

  说明：
    - 首次运行若 web\.env.local 没有 ACCESS_PASSWORD，会自动生成一个并打印在窗口里；
    - 关闭窗口或按 Ctrl+C 即可停止；脚本自己启动的 OCR 进程会一并关闭；
    - 若 8001 已在运行（例如另一个终端手动起的），脚本直接复用，不会重复启动。
#>
param(
  [switch]$Rebuild,
  [int]$Port = 3000
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$web = Join-Path $root 'web'
$ocrDir = Join-Path $root 'services\ocr'
$envFile = Join-Path $web '.env.local'
$logDir = Join-Path $root '_work\logs'

function Write-Step($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }

# ---------- 1. 前置检查 ----------
if (-not (Test-Path $envFile)) {
  throw "缺少 $envFile。请先复制 web\.env.example 为 web\.env.local 并填写密钥。"
}

$envText = Get-Content $envFile -Raw
$required = @('NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'DEEPSEEK_API_KEY', 'EMBEDDING_API_KEY', 'OCR_SERVICE_TOKEN')
$missing = @()
foreach ($k in $required) {
  if ($envText -notmatch "(?m)^\s*$k\s*=\s*\S") { $missing += $k }
}
if ($missing.Count -gt 0) {
  throw "web\.env.local 缺少配置：$($missing -join ', ')"
}

# 内网演示默认加一道口令，避免同网段任何人拿到地址就能改数据
if ($envText -notmatch '(?m)^\s*ACCESS_PASSWORD\s*=\s*\S') {
  $chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'.ToCharArray()
  $pwd = -join (1..12 | ForEach-Object { $chars[(Get-Random -Maximum $chars.Length)] })
  Add-Content -Path $envFile -Value "`r`n# 内网演示访问口令（HTTP Basic Auth，用户名任意）。改完需重启本脚本。`r`nACCESS_PASSWORD=$pwd"
  Write-Host ''
  Write-Host "已生成访问口令：$pwd" -ForegroundColor Green
  Write-Host '（浏览器弹窗里用户名随便填，密码填上面这串；已写入 web\.env.local）'
  Write-Host ''
}

# OCR 服务优先用 services\ocr 下的虚拟环境（3.11，系统 python 若是 3.13 装不上 rapidocr）
$ocrPy = Join-Path $ocrDir '.venv311\Scripts\python.exe'
if (-not (Test-Path $ocrPy)) { $ocrPy = 'python' }

& $ocrPy -c "import uvicorn" 2>$null
if ($LASTEXITCODE -ne 0) {
  throw "Python 缺少 OCR 依赖（当前解释器 $ocrPy）。请执行：cd services\ocr; python -m pip install -r requirements.txt"
}

if (-not (Test-Path (Join-Path $web 'node_modules'))) {
  throw '未安装前端依赖，请先执行：cd web; npm install'
}

# ---------- 2. OCR 服务 ----------
$ocrProc = $null
$workerProc = $null
$ocrUp = $false
try {
  $r = Invoke-WebRequest -Uri 'http://127.0.0.1:8001/health' -UseBasicParsing -TimeoutSec 3
  if ($r.StatusCode -eq 200) { $ocrUp = $true }
} catch { }

if ($ocrUp) {
  Write-Step 'OCR 服务已在 8001 运行，直接复用'
} else {
  New-Item -ItemType Directory -Force -Path $logDir | Out-Null
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $ocrOut = Join-Path $logDir "ocr-$stamp.out.log"
  $ocrErr = Join-Path $logDir "ocr-$stamp.err.log"
  Write-Step "启动 OCR 服务（日志 _work\logs\ocr-$stamp.*.log）"
  $ocrProc = Start-Process -FilePath $ocrPy `
    -ArgumentList '-m', 'uvicorn', 'main:app', '--host', '127.0.0.1', '--port', '8001' `
    -WorkingDirectory $ocrDir `
    -RedirectStandardOutput $ocrOut -RedirectStandardError $ocrErr `
    -PassThru -WindowStyle Hidden

  $deadline = (Get-Date).AddSeconds(90)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 800
    try {
      $r = Invoke-WebRequest -Uri 'http://127.0.0.1:8001/health' -UseBasicParsing -TimeoutSec 2
      if ($r.StatusCode -eq 200) { $ocrUp = $true; break }
    } catch { }
  }
  if (-not $ocrUp) { throw "OCR 服务 90 秒内未就绪，详见 $ocrErr" }
  Write-Step 'OCR 服务就绪'
}

# ---------- 3. 构建 + 启动 Web ----------
try {
  $buildId = Join-Path $web '.next\BUILD_ID'
  if ($Rebuild -or -not (Test-Path $buildId)) {
    Write-Step '构建前端（首次启动或指定 -Rebuild）'
    Push-Location $web
    try { & npm run build } finally { Pop-Location }
    if ($LASTEXITCODE -ne 0) { throw '前端构建失败' }
  }

  $ips = Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.IPAddress -notmatch '^(127\.|169\.254\.)' } |
    Select-Object -ExpandProperty IPAddress

  Write-Host ''
  Write-Step '内网访问地址（同网段其他电脑可直接打开）'
  foreach ($ip in $ips) { Write-Host "    http://${ip}:$Port" -ForegroundColor Green }
  Write-Host "    本机 http://127.0.0.1:$Port"
  Write-Host '    首次访问如被 Windows 防火墙拦截，选择“允许访问”。'
  Write-Host '    按 Ctrl+C 停止服务。'
  Write-Host ''

  Push-Location $web
  # 本机识别工人：跟这个实例用同一个库（npm start 读 .env.local = 生产库，--prod 才取得到任务）
  $workerLog = Join-Path $logDir "worker-$((Get-Date).ToString('yyyyMMdd-HHmmss')).out.log"
  Write-Step "启动识别工人（生产库），日志 $workerLog"
  $workerProc = Start-Process -FilePath 'node.exe' -ArgumentList 'scripts\ocr-worker.mjs', '--prod' `
    -WorkingDirectory $web -RedirectStandardOutput $workerLog `
    -RedirectStandardError ($workerLog -replace '\.out\.log$', '.err.log') -PassThru -WindowStyle Hidden
  try { & npm start -- -H 0.0.0.0 -p $Port } finally { Pop-Location }
}
finally {
  if ($workerProc -and -not $workerProc.HasExited) {
    Write-Step '停止识别工人'
    Stop-Process -Id $workerProc.Id -Force -ErrorAction SilentlyContinue
  }
  if ($ocrProc -and -not $ocrProc.HasExited) {
    Write-Step '停止 OCR 服务'
    Stop-Process -Id $ocrProc.Id -Force -ErrorAction SilentlyContinue
  }
}
