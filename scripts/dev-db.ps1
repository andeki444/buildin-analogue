param(
    [string]$PgBin = 'C:\Program Files\PostgreSQL\18\bin',
    [ValidateRange(1024, 65535)][int]$Port = 55434,
    [switch]$InitializeOnly
)

$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$runtime = Join-Path $project '.runtime'
$pgData = Join-Path $runtime 'dev-postgres'
$passwordFile = Join-Path $runtime 'dev-postgres-password.txt'
$envLocal = Join-Path $project '.env.local'
$initdb = Join-Path $PgBin 'initdb.exe'
$postgres = Join-Path $PgBin 'postgres.exe'

if (-not (Test-Path -LiteralPath $postgres) -or -not (Test-Path -LiteralPath $initdb)) {
    throw 'Укажите каталог bin установленной PostgreSQL 18 через -PgBin.'
}

New-Item -ItemType Directory -Path $runtime -Force | Out-Null
if (-not (Test-Path -LiteralPath $passwordFile)) {
    if (Test-Path -LiteralPath (Join-Path $pgData 'PG_VERSION')) {
        throw "Для существующей базы нужен исходный файл пароля $passwordFile. Восстановите его из резервной копии."
    }
    $random = New-Object byte[] 32
    $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $generator.GetBytes($random) } finally { $generator.Dispose() }
    $password = ([BitConverter]::ToString($random)).Replace('-', '').ToLowerInvariant()
    [IO.File]::WriteAllText($passwordFile, "$password`n", [Text.Encoding]::ASCII)
}

if (-not (Test-Path -LiteralPath (Join-Path $pgData 'PG_VERSION'))) {
    & $initdb -D $pgData --username=dubl --auth=scram-sha-256 --encoding=UTF8 '--locale-provider=builtin' '--builtin-locale=C.UTF-8' "--pwfile=$passwordFile"
    if ($LASTEXITCODE -ne 0) { throw "Не удалось создать локальный кластер PostgreSQL ($LASTEXITCODE)." }
}

if (-not (Test-Path -LiteralPath $envLocal)) {
    $password = [IO.File]::ReadAllText($passwordFile).Trim()
    $settings = @(
        "DATABASE_URL=postgresql://dubl:${password}@127.0.0.1:${Port}/postgres"
        'APP_ORIGIN=http://localhost:3000'
        'COOKIE_SECURE=false'
        'COLLAB_HOST=127.0.0.1'
    )
    [IO.File]::WriteAllLines($envLocal, $settings, [Text.Encoding]::ASCII)
} else {
    Write-Host 'Использую существующий .env.local. Проверьте, что DATABASE_URL указывает на этот кластер и порт.'
}

if ($InitializeOnly) { return }
Write-Host "Локальная PostgreSQL будет доступна по адресу 127.0.0.1:$Port. Оставьте это окно открытым."
& $postgres -D $pgData -h 127.0.0.1 -p $Port
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
