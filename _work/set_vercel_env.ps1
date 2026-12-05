# 批量写入 Vercel Production 环境变量（只读演示 · 隔离测试库）
# 规则：Supabase 三件套取 .env.test.local（测试库）；模型/阈值取 .env.local；
#       OCR_* / DB_PASSWORD / APP_BASE_URL / DEMO_USER 不上云；ACCESS_PASSWORD 单独确认后再写。
# 值经 stdin 传入 CLI，不在命令行参数与日志中暴露明文。

$ErrorActionPreference = 'Continue'
$web = Join-Path (Split-Path -Parent $PSScriptRoot) 'web'
Set-Location $web

$env:HTTP_PROXY  = 'http://127.0.0.1:7897'
$env:HTTPS_PROXY = 'http://127.0.0.1:7897'
# VERCEL_TOKEN 由调用方通过环境变量传入，不写在脚本里。

function Read-Env($p) {
    $h = @{}
    Get-Content $p | ForEach-Object {
        if ($_ -match '^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$') {
            $h[$matches[1]] = $matches[2].Trim().Trim('"').Trim("'")
        }
    }
    return $h
}

$local = Read-Env "$web\.env.local"
$test  = Read-Env "$web\.env.test.local"

# 显式默认值（本地文件未配、代码兜底口径一致）
$defaults = @{
    'SIMILAR_RECALL_MIN'  = '0.45'
    'SIMILAR_MID_SIMILARITY' = '0.55'
}

# 映射：key -> 来源（test / local / default）
$plan = @(
    @{ k = 'NEXT_PUBLIC_SUPABASE_URL';          src = 'test' },
    @{ k = 'NEXT_PUBLIC_SUPABASE_ANON_KEY';     src = 'test' },
    @{ k = 'SUPABASE_SERVICE_ROLE_KEY';         src = 'test' },
    @{ k = 'SUPABASE_BUCKET_DRAWINGS';          src = 'test' },
    @{ k = 'SUPABASE_BUCKET_EXPORTS';           src = 'test' },
    @{ k = 'SIGNED_URL_TTL';                     src = 'test' },
    @{ k = 'ENABLE_UPLOAD';                      src = 'test' },
    @{ k = 'DEEPSEEK_API_KEY';                   src = 'local' },
    @{ k = 'DEEPSEEK_BASE_URL';                 src = 'local' },
    @{ k = 'DEEPSEEK_MODEL';                    src = 'local' },
    @{ k = 'DEEPSEEK_TEMPERATURE_EXTRACT';       src = 'local' },
    @{ k = 'DEEPSEEK_TEMPERATURE_GENERATE';      src = 'local' },
    @{ k = 'DEEPSEEK_TIMEOUT_MS';               src = 'local' },
    @{ k = 'EMBEDDING_BASE_URL';                 src = 'local' },
    @{ k = 'EMBEDDING_API_KEY';                  src = 'local' },
    @{ k = 'EMBEDDING_MODEL';                    src = 'local' },
    @{ k = 'EMBEDDING_DIM';                      src = 'local' },
    @{ k = 'CONF_AUTO';                          src = 'local' },
    @{ k = 'CONF_YELLOW';                        src = 'local' },
    @{ k = 'SIMILAR_CARDS_TOPN';                 src = 'local' },
    @{ k = 'SIMILAR_MIN_SIMILARITY';             src = 'local' },
    @{ k = 'SIMILAR_RECALL_MIN';                 src = 'default' },
    @{ k = 'SIMILAR_MID_SIMILARITY';             src = 'default' }
)

foreach ($item in $plan) {
    $k = $item.k
    switch ($item.src) {
        'test'    { $v = $test[$k] }
        'local'   { $v = $local[$k] }
        'default' { $v = $defaults[$k] }
    }
    if ([string]::IsNullOrWhiteSpace($v)) {
        Write-Host "[SKIP] $k (empty, source=$($item.src))"
        continue
    }
    $v | npx --yes vercel env add $k --environment production --force --yes
    if ($LASTEXITCODE -eq 0) {
        Write-Host "[OK]   $k"
    } else {
        Write-Host "[FAIL] $k (exit=$LASTEXITCODE)"
    }
}
