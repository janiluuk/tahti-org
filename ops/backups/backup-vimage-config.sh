#!/bin/bash
# Nightly encrypted backup of vimage's config and secrets (stack.env files,
# compose files, /etc, cron, /usr/local/sbin, root's keys), pushed to
# vimage6. Data (Postgres, MinIO, uploads) is covered by backup.sh and
# backup-other-services.sh.
set -euo pipefail
REPO=/share/disk2/backups/vimage-config-restic
PASS=/root/.config/restic/vimage-config.pass
log() { echo "[$(date -u +%FT%TZ)] $*"; }
mkdir -p "$REPO" /root/.config/restic && chmod 700 /share/disk2/backups /root/.config/restic
[ -s "$PASS" ] || (umask 077; head -c 48 /dev/urandom | base64 | tr -d '/+=\n' > "$PASS")
crontab -l > /root/.crontab.txt 2>/dev/null || true
restic() {
  docker run --rm -e RESTIC_PASSWORD_FILE=/pass -e RESTIC_REPOSITORY=/repo \
    -v "$PASS":/pass:ro -v "$REPO":/repo \
    -v /srv:/src/srv:ro -v /etc:/src/etc:ro -v /usr/local:/src/usr-local:ro \
    -v /root:/src/root:ro -v /var/spool/cron:/src/var-spool-cron:ro \
    --hostname vimage vimage-backup ionice -c3 restic "$@"
}
[ -f "$REPO/config" ] || restic init
log "restic backup"
restic backup --tag nightly /src \
  --exclude '/src/srv/backups' --exclude '/src/srv/*/data' --exclude '/src/srv/*/*/data' \
  --exclude 'node_modules' --exclude '.git' --exclude '.turbo' --exclude 'dist' \
  --exclude '/src/root/.cache' --exclude '/src/root/.local/share/pnpm' --exclude '/src/root/.npm' \
  --exclude-larger-than 200M
restic forget --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune
docker run --rm -v "$REPO":/r alpine:3.21 chmod -R go-rwx /r
log "push to vimage6"
if rsync -a -e "ssh -i /root/.ssh/vimage6_backup_ed25519 -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10" "$REPO/" jani@192.168.2.105:vimage-config-restic/; then
  log "pushed"
  ts=$(date +%s)
else
  log "WARNING: push to vimage6 failed"
  ts=$(cat /var/lib/node_exporter/textfile_collector/.vimage-config-ts 2>/dev/null || echo 0)
fi
echo "$ts" > /var/lib/node_exporter/textfile_collector/.vimage-config-ts
printf '# HELP tahti_ops_backup_last_success_timestamp_seconds Unix timestamp of the newest local backup file. 0 when unknown.\n# TYPE tahti_ops_backup_last_success_timestamp_seconds gauge\ntahti_ops_backup_last_success_timestamp_seconds{service="vimage-config"} %s\n' "$ts" \
  > /var/lib/node_exporter/textfile_collector/tahti_backup_vimage_config.prom
log "done"
