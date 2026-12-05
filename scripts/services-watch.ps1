# 本地服务守护：每 30 秒巡检 3000(web) / 8001(OCR)，掉了自动拉起。
# 由启动文件夹里的「PCS服务守护.vbs」在登录后静默启动；也可手动 run。
$ErrorActionPreference = 'SilentlyContinue'

$ProjectRoot = 'C:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation'
$WebDir      = Join-Path $ProjectRoot 'web'
$OcrDir      = Join-Path $ProjectRoot 'services\ocr'
$OcrPython   = Join-Path $OcrDir '.venv311\Scripts\python.exe'
$LogDir      = Join-Path $env:TEMP 'pcs-logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$WatchLog    = Join-Path $LogDir 'watch.log'
$LockFile    = Join-Path $env:TEMP 'pcs-watch.pid'

function Write-Log([string]$msg) {
  $line = "{0} {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Add-Content -LiteralPath $WatchLog -Value $line -Encoding utf8
  if ((Test-Path $WatchLog) -and ((Get-Item $WatchLog).Length -gt 10MB)) {
    Move-Item $WatchLog "$WatchLog.1" -Force
  }
}

function Get-PortOwner([int]$Port) {
  (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess
}

# 单实例保护
$oldPid = Get-Content -LiteralPath $LockFile -ErrorAction SilentlyContinue
if ($oldPid -and (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) {
  exit 0
}
Set-Content -LiteralPath $LockFile -Value $PID

Write-Log "watchdog 启动 (pid=$PID)"

while ($true) {
  if (-not (Get-PortOwner 3000)) {
    Write-Log 'web 3000 掉了，拉起中'
    Start-Process -FilePath 'npm.cmd' -ArgumentList 'run', 'dev' -WorkingDirectory $WebDir `
      -RedirectStandardOutput (Join-Path $LogDir 'dev.log') `
      -RedirectStandardError (Join-Path $LogDir 'dev.err.log') -WindowStyle Hidden
  }
  if (-not (Get-PortOwner 8001)) {
    Write-Log 'ocr 8001 掉了，拉起中'
    Start-Process -FilePath $OcrPython -ArgumentList '-m', 'uvicorn', 'main:app', '--host', '127.0.0.1', '--port', '8001' `
      -WorkingDirectory $OcrDir -RedirectStandardOutput (Join-Path $LogDir 'ocr.log') `
      -RedirectStandardError (Join-Path $LogDir 'ocr.err.log') -WindowStyle Hidden
  }
  Start-Sleep -Seconds 30
}
