# 一键生产部署（Vercel CLI，自带被墙 IP 兜底）
#
# 背景：本机解析 api.vercel.com 得到的 IP 时常被掐，CLI 直接跑会 "Error: fetch failed"。
# 这个脚本先探测哪个 Vercel IP 通，再决定直连还是走本地隧道，然后部署并验收。
#
# 用法：
#   pwsh -File ops/vercel-deploy.ps1              # 部署 + 验收
#   pwsh -File ops/vercel-deploy.ps1 -DryRun      # 只探测与打印计划，不部署
#   pwsh -File ops/vercel-deploy.ps1 -SkipVerify  # 部署但不查健康检查

param(
  [string]$ProjectDir = (Split-Path -Parent $PSScriptRoot),
  [int]$ProxyPort = 8899,
  [string]$HealthUrl = 'https://drawing-card-proxy.pages.dev/api/health',
  [string[]]$CandidateIps = @('76.76.21.9', '76.76.21.22', '216.198.79.1'),
  [switch]$DryRun,
  [switch]$SkipVerify
)

$ErrorActionPreference = 'Stop'
$web = Join-Path $ProjectDir 'web'
if (-not (Test-Path (Join-Path $web 'package.json'))) { throw "找不到 $web\package.json，检查 -ProjectDir" }

function Find-Node {
  $sandbox = 'C:\Users\bingyu\AppData\Local\Doubao\User Data\sandbox_runtime\bases\fa694f517e5995233c80a9a8db5212c2\node'
  if (Test-Path (Join-Path $sandbox 'node.exe')) { return (Join-Path $sandbox 'node.exe') }
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  throw '找不到 node.exe'
}

function Find-Vc {
  $sandbox = 'C:\Users\bingyu\AppData\Local\Doubao\User Data\sandbox_runtime\bases\fa694f517e5995233c80a9a8db5212c2\node'
  if (Test-Path (Join-Path $sandbox 'vc.cmd')) { return (Join-Path $sandbox 'vc.cmd') }
  $cmd = Get-Command vc -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  throw '找不到 vc.cmd，先 npm i -g vercel'
}

function Test-ApiIp([string]$ip) {
  $code = & curl.exe -s -o NUL -w "%{http_code}" --max-time 8 --resolve "api.vercel.com:443:$ip" https://api.vercel.com/v2/user 2>$null
  return [string]$code
}

$node = Find-Node
$vc = Find-Vc
Write-Host "[1/4] 探测 Vercel API 连通性…"

$direct = & curl.exe -s -o NUL -w "%{http_code}" --max-time 8 https://api.vercel.com/v2/user 2>$null
$directOk = $direct -in @('200', '401', '403')
Write-Host ("      直连: HTTP {0}" -f $direct)

$chosen = $null
if (-not $directOk) {
  foreach ($ip in $CandidateIps) {
    $code = Test-ApiIp $ip
    Write-Host ("      {0,-16} HTTP {1}" -f $ip, $code)
    if ($code -in @('200', '401', '403')) { $chosen = $ip; break }
  }
  if (-not $chosen) { throw '所有候选 IP 都不通。换网络（热点/VPN）后重试，或去 Vercel 面板手动操作。' }
}

if ($DryRun) {
  Write-Host ("      [DryRun] 结论: " + $(if ($directOk) { '直连部署' } else { "经本地隧道 127.0.0.1:$ProxyPort -> $chosen" }))
  exit 0
}

$proxy = $null
$oldHttps = $env:HTTPS_PROXY
$oldHttp = $env:HTTP_PROXY
try {
  if (-not $directOk) {
    Write-Host ("[2/4] 起本地隧道 127.0.0.1:{0} -> {1}" -f $ProxyPort, $chosen)
    $env:CANDIDATE_IP = $chosen
    $env:PROXY_PORT = "$ProxyPort"
    $proxyScript = Join-Path $PSScriptRoot 'vercel-connect-proxy.cjs'
    # 路径含空格，Start-Process 不会自动加引号，必须自己包
    $proxyLog = Join-Path $env:TEMP 'vercel-proxy.log'
    $proxy = Start-Process -FilePath $node -ArgumentList "`"$proxyScript`"" -PassThru -WindowStyle Hidden `
      -RedirectStandardOutput $proxyLog -RedirectStandardError "$proxyLog.err"
    $ready = $false
    foreach ($i in 1..20) {
      Start-Sleep -Milliseconds 400
      if (Get-NetTCPConnection -State Listen -LocalPort $ProxyPort -ErrorAction SilentlyContinue) { $ready = $true; break }
    }
    if (-not $ready) {
      $why = @(Get-Content "$proxyLog.err" -ErrorAction SilentlyContinue) -join ' / '
      throw "隧道没起来（端口 $ProxyPort 被占？）：$why"
    }
    $env:HTTPS_PROXY = "http://127.0.0.1:$ProxyPort"
    $env:HTTP_PROXY = $env:HTTPS_PROXY
  } else {
    Write-Host '[2/4] 直连可用，跳过隧道'
  }

  Write-Host '[3/4] 部署中（约 1–4 分钟）…'
  Push-Location $web
  try {
    $out = & $vc --prod --yes 2>&1 | Out-String
  } finally { Pop-Location }

  $url = ([regex]::Match($out, 'https://[a-z0-9-]+\.vercel\.app')).Value
  if (-not $url) {
    Write-Host $out
    throw '部署输出里没有 vercel.app 地址，看上面的报错'
  }
  Write-Host ("      新部署: {0}" -f $url)
} finally {
  if ($proxy) { Stop-Process -Id $proxy.Id -Force -ErrorAction SilentlyContinue }
  $env:HTTPS_PROXY = $oldHttps
  $env:HTTP_PROXY = $oldHttp
  Remove-Item Env:CANDIDATE_IP, Env:PROXY_PORT -ErrorAction SilentlyContinue
}

if ($SkipVerify) { Write-Host '[4/4] 已跳过验收'; exit 0 }

Write-Host "[4/4] 验收 $HealthUrl"
$ok = $false
foreach ($i in 1..6) {
  $code = & curl.exe -s -o "$env:TEMP\vc-health.json" -w "%{http_code}" --max-time 25 $HealthUrl 2>$null
  $body = Get-Content "$env:TEMP\vc-health.json" -Raw -ErrorAction SilentlyContinue
  Write-Host ("      HTTP {0} {1}" -f $code, $body)
  # 503 + JSON 是新构建（OCR 未起属正常）；307/302 说明别名还指向旧部署
  if ($code -eq '503' -or $code -eq '200') { $ok = $true; break }
  Start-Sleep 8
}
if (-not $ok) { Write-Warning '健康检查仍是跳转：别名可能还没切到新部署，等 1 分钟再查，或去面板 Promote 新部署。'; exit 2 }
Write-Host '部署完成，生产别名已指向新构建。'
