# 带系统代理的 git push
#
# 为什么需要：浏览器能打开 GitHub，是因为它读 Windows 系统代理设置
# （HKCU\...\Internet Settings\ProxyServer，常见是 Clash 的 127.0.0.1:7897）。
# 但 git / curl 不读系统代理，只认 http.proxy 配置或 HTTPS_PROXY 环境变量，
# 所以会出现"浏览器打得开、git push 报 Connection was reset"的假故障。
#
# 用法：
#   pwsh -File ops/git-push.ps1                # 推 main
#   pwsh -File ops/git-push.ps1 -Branch feat/chat
#   pwsh -File ops/git-push.ps1 -DryRun        # 只测连通，不推

param(
  [string]$RepoDir = (Split-Path -Parent $PSScriptRoot),
  [string]$Branch = 'main',
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

function Get-SystemProxy {
  try {
    $is = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction Stop
    if (-not $is.ProxyEnable) { return $null }
    $server = [string]$is.ProxyServer
    if (-not $server) { return $null }
    # 形如 127.0.0.1:7897 或 http=127.0.0.1:8080;https=...
    if ($server -match '=') {
      $map = @{}
      foreach ($part in $server -split ';') {
        $kv = $part -split '=', 2
        if ($kv.Count -eq 2) { $map[$kv[0].Trim().ToLower()] = $kv[1].Trim() }
      }
      $server = $map['https'] ?? $map['http']
      if (-not $server) { return $null }
    }
    if ($server -notmatch '^https?://') { $server = "http://$server" }
    return $server.TrimEnd('/')
  } catch {
    return $null
  }
}

Push-Location $RepoDir
try {
  $proxy = Get-SystemProxy
  if ($proxy) {
    Write-Host "[proxy] 使用系统代理 $proxy"
    $env:HTTPS_PROXY = $proxy
    $env:HTTP_PROXY = $proxy
  } else {
    Write-Host '[proxy] 系统未启用代理，走直连'
  }

  $repo = (git remote get-url origin)
  Write-Host "[git] $repo  branch=$Branch"

  if ($DryRun) {
    $code = & curl.exe -s -o NUL -w "%{http_code}" --max-time 12 https://github.com 2>$null
    Write-Host "[dry-run] github.com -> HTTP $code（200 即可推）"
    exit 0
  }

  git push origin $Branch
  if ($LASTEXITCODE -ne 0) {
    Write-Warning '推送失败：若刚才是"Connection was reset"，先确认代理软件在运行；或换网络后重试。提交本身已在本地，不会丢。'
    exit $LASTEXITCODE
  }
  git log --oneline -1
} finally {
  Pop-Location
}
