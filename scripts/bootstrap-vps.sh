#!/usr/bin/env bash
set -euo pipefail
umask 077

ip="${1:?IPv4 is required}"
checksum="${2:?Release checksum is required}"
release_dir="$(pwd -P)"
app=/opt/dubl
fail() { printf '%s\n' "$*" >&2; exit 1; }

[[ $EUID == 0 ]] || fail 'Для первого развёртывания нужны права root или sudo.'
[[ $ip =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ && $checksum =~ ^[a-f0-9]{64}$ ]] || fail 'Некорректный адрес или SHA-256.'
printf '%s  release.tar.gz\n' "$checksum" | sha256sum -c -
grep -Eq '^ssh-ed25519 [A-Za-z0-9+/=]+( [[:graph:] ]+)?$' backup-recipient.pub || fail 'Нужен открытый ключ резервного копирования Ed25519.'

. /etc/os-release
[[ ${ID:-} == ubuntu && ${VERSION_ID:-} == 24.04 ]] || fail 'Этот скрипт подготовлен для Ubuntu 24.04.'
[[ ! -L $app ]] || fail 'Каталог приложения является символической ссылкой.'
if [[ -d $app && -n $(find "$app" -mindepth 1 -maxdepth 1 -print -quit) ]]; then
  [[ -f $app/.release-sha256 && $(<"$app/.release-sha256") == "$checksum" ]] || fail 'В /opt/dubl уже есть другое развёртывание. Для обновления используйте существующую установку.'
fi

ram_kb=$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)
swap_kb=$(awk '/^SwapTotal:/ {print $2}' /proc/meminfo)
(( ram_kb >= 1700000 )) || fail 'Нужно не менее 2 ГБ оперативной памяти.'
if (( ram_kb < 3000000 && swap_kb < 1500000 )); then
  swap_file=/swapfile-dubl
  [[ ! -e $swap_file && ! -L $swap_file ]] || fail 'Проверьте существующий /swapfile-dubl и активируйте его.'
  (( $(df -Pk / | awk 'NR==2 {print $4}') >= 8000000 )) || fail 'Для сборки и подкачки нужно не менее 8 ГБ свободного диска.'
  fallocate -l 2G "$swap_file"
  chmod 600 "$swap_file"
  mkswap "$swap_file"
  swapon "$swap_file"
  printf '%s none swap sw 0 0\n' "$swap_file" >> /etc/fstab
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y ca-certificates curl openssl age cron
if ! docker compose version >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  cat > /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: ${VERSION_CODENAME}
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
  apt-get update -qq
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
systemctl enable --now docker cron

install -d -m 0700 "$app"
cd "$app"
if [[ ! -f .release-sha256 ]]; then
  tar --no-same-permissions --no-same-owner -xzf "$release_dir/release.tar.gz"
  printf '%s\n' "$checksum" > .release-sha256
fi
if [[ ! -e .env ]]; then
  cat > .env <<EOF
PUBLIC_SITE=https://$ip
APP_ORIGIN=https://$ip
COOKIE_SECURE=true
DUBL_BIND=0.0.0.0
DUBL_HTTP_PORT=80
DUBL_HTTPS_PORT=443
DUBL_CADDYFILE=Caddyfile.ip
POSTGRES_PASSWORD=$(openssl rand -hex 32)
APP_DB_PASSWORD=$(openssl rand -hex 32)
EOF
fi
grep -Fxq "APP_ORIGIN=https://$ip" .env || fail 'Адрес отличается от уже настроенного в .env.'
install -d -m 0700 backups
if [[ -e backups/recipient.txt ]]; then
  cmp -s "$release_dir/backup-recipient.pub" backups/recipient.txt || fail 'Открытый ключ бэкапов отличается от уже настроенного.'
else
  install -m 0600 "$release_dir/backup-recipient.pub" backups/recipient.txt
fi

export COMPOSE_PARALLEL_LIMIT=1
docker compose config -q
docker compose build web
docker compose up -d --no-build
for attempt in {1..45}; do
  if curl -4fsS --max-time 3 --connect-to "$ip:443:127.0.0.1:443" "https://$ip/api/health"; then
    printf '\n'
    bash scripts/backup.sh
    printf '17 3 * * * root /usr/bin/bash /opt/dubl/scripts/backup.sh >> /var/log/dubl-backup.log 2>&1\n' > /etc/cron.d/dubl-backup
    chmod 0644 /etc/cron.d/dubl-backup
    printf 'https://%s/\n' "$ip"
    exit 0
  fi
  sleep 4
done
docker compose ps
docker compose logs --tail 30 proxy
fail 'HTTPS ещё недоступен. Проверьте публичный IPv4 и входящие порты 80/443.'
