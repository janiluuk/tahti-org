#!/bin/bash
# Nightly, after backup.sh: keeps pi4's staged configs and Tahti's dumps +
# media mirror in encrypted restic repos on /share/disk1, then copies every
# restic repo to the external SSD on web.local (write-only key, mirrored).
set -uo pipefail
B=/share/disk1/backups
PROM=/var/lib/node_exporter/textfile_collector/tahti_backup_extra.prom
log() { echo "[$(date -u +%FT%TZ)] $*"; }
mkdir -p "$B" /root/.config/restic && chmod 700 "$B" /root/.config/restic
declare -A ts
pass() { local f=/root/.config/restic/$1.pass; [ -s "$f" ] || (umask 077; head -c 48 /dev/urandom | base64 | tr -d '/+=\n' > "$f"); echo "$f"; }
restic_at() {
  local repo=$1 pw=$2; shift 2
  docker run --rm -e RESTIC_PASSWORD_FILE=/pass -e RESTIC_REPOSITORY=/repo \
    -v "$pw":/pass:ro -v "$repo":/repo "${MOUNTS[@]}" --hostname vimage vimage-backup ionice -c3 restic "$@"
}
backup_repo() {
  local name=$1; shift
  local repo=$B/$name-restic pw; pw=$(pass "$name")
  mkdir -p "$repo"
  [ -f "$repo/config" ] || restic_at "$repo" "$pw" init >/dev/null
  if restic_at "$repo" "$pw" backup --tag nightly "$@" && \
     restic_at "$repo" "$pw" forget --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune >/dev/null; then
    ts[$name]=$(date +%s); log "$name: snapshot saved"
  else
    log "WARNING: $name backup failed"
  fi
}

log "pull pi4 staging"
mkdir -p "$B/pi4-staging"
if rsync -a --delete -e "ssh -i /root/.ssh/pi4_pull_ed25519 -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10" jani@192.168.2.6:/ "$B/pi4-staging/"; then
  MOUNTS=(-v "$B/pi4-staging":/src/pi4:ro)
  backup_repo pi4 /src/pi4
else
  log "WARNING: pull from pi4 failed"
fi

MOUNTS=(-v /share/disk2/tahti-backups/pg:/src/tahti/pg:ro -v /share/disk2/tahti-backups/minio-mirror:/src/tahti/minio:ro)
backup_repo tahti-data /src/tahti

KEY="ssh -i /root/.ssh/weblocal_backup_ed25519 -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10"
for repo in tahti-data pi4 vimage6 vimage-config; do
  src=$B/$repo-restic; [ "$repo" = vimage-config ] && src=/share/disk2/backups/vimage-config-restic
  [ -d "$src" ] || continue
  if rsync -a --delete -e "$KEY" "$src/" "pi@192.168.2.10:$repo-restic/"; then
    ts[weblocal-$repo]=$(date +%s); log "copied $repo to web.local"
  else
    log "WARNING: copy of $repo to web.local failed"
  fi
done
if [ -d "$B/pi4-restic" ] && rsync -a -e "ssh -i /root/.ssh/vimage6_backup_ed25519 -o IdentitiesOnly=yes -o ConnectTimeout=10" "$B/pi4-restic/" jani@192.168.2.105:pi4-restic/; then
  log "copied pi4 to vimage6"
fi

{
  echo "# HELP tahti_ops_backup_last_success_timestamp_seconds Unix timestamp of the newest local backup file. 0 when unknown."
  echo "# TYPE tahti_ops_backup_last_success_timestamp_seconds gauge"
  for k in "${!ts[@]}"; do echo "tahti_ops_backup_last_success_timestamp_seconds{service=\"$k\"} ${ts[$k]}"; done
} > "$PROM.tmp"
old=$(cat "$PROM" 2>/dev/null | grep -v '^#' || true)
while read -r line; do
  [ -z "$line" ] && continue
  svc=$(echo "$line" | sed -E 's/.*service="([^"]+)".*/\1/')
  grep -q "service=\"$svc\"" "$PROM.tmp" || echo "$line" >> "$PROM.tmp"
done <<< "$old"
mv "$PROM.tmp" "$PROM"
log "done"
