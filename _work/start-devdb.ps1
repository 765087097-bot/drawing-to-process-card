param([int]$Port = 3001)
$ErrorActionPreference = 'Stop'
$root = 'C:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation'
$envFile = Join-Path $root 'web\.env.development.local'
Get-Content $envFile | ForEach-Object {
  $t = $_.Trim(); if (-not $t -or $t.StartsWith('#')) { return }
  $i = $t.IndexOf('='); if ($i -le 0) { return }
  $k = $t.Substring(0,$i).Trim(); $v = $t.Substring($i+1).Trim().Trim('"').Trim("'")
  [Environment]::SetEnvironmentVariable($k, $v, 'Process')
}
$env:NODE_OPTIONS = '--max-old-space-size=1536'
Set-Location (Join-Path $root 'web')
& npx.cmd next start -p $Port
