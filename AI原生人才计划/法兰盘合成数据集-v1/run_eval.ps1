# 一条命令跑完整套评测：OCR → 抽取 → 四态判定 → 汇总 → HTML 报告
# 用法：
#   .\run_eval.ps1                 # 全量 100 张
#   .\run_eval.ps1 -Limit 5        # 只跑 5 张（调试）
#   .\run_eval.ps1 -Quality 模糊扫描
param(
    [int]$Limit = 0,
    [string]$Quality = "",
    [switch]$NoCache,
    [switch]$Open
)

$ErrorActionPreference = "Stop"
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$envFile = Join-Path $dir "..\..\web\.env.local"

if (-not (Test-Path -LiteralPath $envFile)) {
    Write-Host "找不到 $envFile，无法取 OCR_SERVICE_TOKEN" -ForegroundColor Red
    exit 1
}
$token = [regex]::Match((Get-Content -LiteralPath $envFile -Raw), 'OCR_SERVICE_TOKEN\s*=\s*(\S+)').Groups[1].Value.Trim('"')
if (-not $token) {
    Write-Host "web\.env.local 里没有 OCR_SERVICE_TOKEN" -ForegroundColor Red
    exit 1
}

# OCR 服务没起来就先拉起来（复用项目已有脚本）
try {
    $null = Invoke-WebRequest -Uri "http://127.0.0.1:8001/health" -TimeoutSec 3 -UseBasicParsing
} catch {
    Write-Host "OCR 服务未响应，尝试拉起 services.ps1 ..." -ForegroundColor Yellow
    $svc = Join-Path $dir "..\..\scripts\services.ps1"
    if (Test-Path -LiteralPath $svc) { & $svc -Action start }
    Start-Sleep -Seconds 8
}

$args = @("batch_eval.py", "--dir", $dir, "--provider", "rule", "--token", $token)
if ($Limit -gt 0) { $args += @("--limit", "$Limit") }
if ($Quality) { $args += @("--quality", $Quality) }
if ($NoCache) { $args += "--no-cache" }

Set-Location -LiteralPath $dir
$output = & python @args 2>&1
$output | ForEach-Object { Write-Host $_ }
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$report = ($output | Select-String -Pattern '^REPORT=' | Select-Object -Last 1)
if ($report) {
    $path = ($report.Line -replace '^REPORT=', '').Trim()
    Write-Host "`n报告：$path" -ForegroundColor Green
    if ($Open) { Start-Process $path }
}
