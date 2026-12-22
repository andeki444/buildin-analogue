#!/usr/bin/env bash
set -euo pipefail
umask 077

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
mkdir -p backups
recipient="$(<backups/recipient.txt)"
recipient="${recipient%$'\r'}"
[[ "$recipient" == age1* || "$recipient" == 'ssh-ed25519 '* ]] || { echo 'В backups/recipient.txt нужен открытый ключ age или SSH Ed25519.' >&2; exit 1; }

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
archive="backups/dubl-${timestamp}.dump.age"
tmp="$(mktemp backups/.dubl-XXXXXX)"
trap 'rm -f -- "$tmp"' EXIT

docker compose exec -T db sh -c 'exec pg_dump --username=postgres --dbname="$DUBL_DB_NAME" --format=custom --no-owner --no-acl' \
    | age -R backups/recipient.txt > "$tmp"
test -s "$tmp"
mv -n -- "$tmp" "$archive"
printf '%s\n' "$archive"
