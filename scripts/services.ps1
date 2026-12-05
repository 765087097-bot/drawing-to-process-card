param(
  [ValidateSet('start', 'stop', 'status', 'restart')]
  [string]$Action = 'status'
)

$ErrorActionPreference = 'Continue'
$ProjectRoot = 'C:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation'
$WebDir      = Join-Path $ProjectRoot 'web'
$OcrDir      = Join-Path $ProjectRoot 'services\ocr'
$OcrPython   = Join-Path $OcrDir '.venv311\Scripts\python.exe'
$LogDir      = Join-Path $env:TEMP 'pcs-logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

function Get-PortOwner([int]$Port) {
  (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess
}

function Start-Web {
  if (Get-PortOwner 3000) { return $false }
  $devLog = Join-Path $LogDir 'dev.log'
  if ((Test-Path $devLog) -and ((Get-Item $devLog).Length -gt 20MB)) {
    Move-Item $devLog "$devLog.1" -Force
  }
  Start-Process -FilePath 'npm.cmd' -ArgumentList 'run', 'dev' -WorkingDirectory $WebDir `
    -RedirectStandardOutput $devLog -RedirectStandardError (Join-Path $LogDir 'dev.err.log') `
    -WindowStyle Hidden
  return $true
}

function Start-Ocr {
  if (Get-PortOwner 8001) { return $false }
  Start-Process -FilePath $OcrPython -ArgumentList '-m', 'uvicorn', 'main:app', '--host', '127.0.0.1', '--port', '8001' `
    -WorkingDirectory $OcrDir -RedirectStandardOutput (Join-Path $LogDir 'ocr.log') `
    -RedirectStandardError (Join-Path $LogDir 'ocr.err.log') -WindowStyle Hidden
  return $true
}

function Stop-Port([int]$Port) {
  $owner = Get-PortOwner $Port
  if (-not $owner) { return }
  # 连子进程一起停，避免残留 node 争抢 .next
  $children = Get-CimInstance Win32_Process -Filter "ParentProcessId=$owner" -ErrorAction SilentlyContinue
  foreach ($c in $children) { Stop-Process -Id $c.ProcessId -Force -ErrorAction SilentlyContinue }
  Stop-Process -Id $owner -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 800
}

function Show-Status {
  foreach ($p in 3000, 8001) {
    $owner = Get-PortOwner $p
    "{0}: {1}" -f $p, $(if ($owner) { "UP (pid=$owner)" } else { 'DOWN' })
  }
  try { "OCR health: " + (Invoke-WebRequest 'http://127.0.0.1:8001/health' -TimeoutSec 5 -SkipHttpErrorCheck).Content } catch { 'OCR health: 无响应' }
  try { "Web 首页: HTTP " + (Invoke-WebRequest 'http://127.0.0.1:3000/login' -TimeoutSec 30 -SkipHttpErrorCheck).StatusCode } catch { 'Web 首页: 无响应' }
}

switch ($Action) {
  'start' {
    $w = Start-Web; $o = Start-Ocr
    "web 启动: $w / ocr 启动: $o"
  }
  'stop' {
    Stop-Port 3000; Stop-Port 8001
    '已停止 3000 / 8001'
  }
  'restart' {
    Stop-Port 3000; Stop-Port 8001
    $w = Start-Web; $o = Start-Ocr
    "web 启动: $w / ocr 启动: $o"
  }
}
Show-Status
