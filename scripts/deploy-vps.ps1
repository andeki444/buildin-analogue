param(
    [string]$ServerIp,
    [ValidatePattern('^[a-z_][a-z0-9_-]{0,31}$')][string]$SshUser = 'root',
    [switch]$RefreshPackage
)

$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$deployment = Join-Path $project '.runtime/vps'
$archive = Join-Path $deployment 'dubl-vps.tar.gz'
$sshKey = Join-Path $deployment 'deploy_ed25519'
$backupKey = Join-Path $deployment 'backup_ed25519'
$knownHosts = Join-Path $deployment 'known_hosts'

function Assert-Success([string]$Step) {
    if ($LASTEXITCODE -ne 0) { throw "$Step завершился с кодом $LASTEXITCODE." }
}

if ($ServerIp) {
    $address = $null
    if ($ServerIp -notmatch '^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$' -or
        -not [Net.IPAddress]::TryParse($ServerIp, [ref]$address) -or $address.ToString() -cne $ServerIp) {
        throw 'Укажите публичный IPv4 в обычной десятичной записи.'
    }
}

# Restrict access before generating keys on a potentially shared drive.
$null = New-Item -ItemType Directory -Path $deployment -Force
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& icacls.exe $deployment '/inheritance:r' '/grant:r' "*${sid}:(OI)(CI)F" | Out-Null
Assert-Success 'Настройка доступа к ключам'
foreach ($key in @($sshKey, $backupKey)) {
    if (-not (Test-Path -LiteralPath $key)) {
        $start = New-Object Diagnostics.ProcessStartInfo
        $start.FileName = (Get-Command ssh-keygen.exe).Source
        $start.Arguments = '-q -t ed25519 -N "" -f "' + $key + '" -C dubl-vps'
        $start.UseShellExecute = $false
        $child = [Diagnostics.Process]::Start($start)
        try {
            $child.WaitForExit()
            if ($child.ExitCode -ne 0) { throw "Не удалось создать ключ $key." }
        } finally { $child.Dispose() }
    }
    if (-not (Test-Path -LiteralPath "$key.pub")) { throw "Восстановите открытую часть ключа $key." }
}

$files = @(
    'src', 'migrations', 'scripts/init-db.sh', 'scripts/bootstrap-vps.sh', 'scripts/backup.sh',
    'Caddyfile', 'Caddyfile.ip', 'dubl-routes.caddy', 'compose.yaml', 'Dockerfile',
    '.dockerignore', 'next.config.ts', 'package.json', 'package-lock.json', 'tsconfig.json'
)
if ($RefreshPackage -or -not (Test-Path -LiteralPath $archive)) {
    & tar.exe -czf $archive -C $project @files
    Assert-Success 'Создание архива'
}
$entries = & tar.exe -tzf $archive
Assert-Success 'Чтение архива'
if ($entries -notcontains 'scripts/bootstrap-vps.sh' -or
    ($entries | Where-Object { $_ -match '(^|/)(\.env[^/]*|\.runtime|\.git|node_modules|[^/]*ed25519)(/|$)' })) {
    throw 'Проверка состава архива не прошла.'
}
$hash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()

if (-not $ServerIp) {
    Write-Host "Архив проверен: $archive"
    Write-Host "Открытый ключ для панели VPS: $sshKey.pub"
    Get-Content -LiteralPath "$sshKey.pub"
    return
}

$target = "$SshUser@$ServerIp"
$options = @('-i', $sshKey, '-o', 'IdentitiesOnly=yes', '-o', "UserKnownHostsFile=$knownHosts", '-o', 'StrictHostKeyChecking=ask', '-o', 'ConnectTimeout=12')
$remote = & ssh.exe @options $target 'umask 077; mktemp -d'
Assert-Success 'Создание каталога на VPS'
if ($remote -notmatch '^/tmp/tmp\.[a-zA-Z0-9]+$') { throw 'SSH не вернул ожидаемый временный каталог.' }
& scp.exe @options $archive "${target}:${remote}/release.tar.gz"
Assert-Success 'Загрузка архива'
& scp.exe @options "$backupKey.pub" "${target}:${remote}/backup-recipient.pub"
Assert-Success 'Загрузка открытого ключа бэкапов'
$sudo = if ($SshUser -eq 'root') { '' } else { 'sudo -n ' }
& ssh.exe @options $target "cd '$remote' && printf '%s  release.tar.gz\n' '$hash' | sha256sum -c - && tar -xzf release.tar.gz scripts/bootstrap-vps.sh && ${sudo}bash scripts/bootstrap-vps.sh '$ServerIp' '$hash'"
Assert-Success 'Развёртывание на VPS'
& curl.exe -4fsS --max-time 15 "https://$ServerIp/api/health"
Assert-Success 'Проверка HTTPS с Windows'
Write-Host "`nПриложение доступно: https://$ServerIp/"
