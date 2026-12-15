#!/bin/bash
# Pulls vimage6's encrypted restic repo (its mail, Gitea, Grafana, MariaDB,
# configs) to vimage's /share/disk1, a different machine and disk from the
# source. Password: /root/.config/restic/vimage6.pass (also keep it offline).
set -uo pipefail
DEST=/share/disk1/backups/vimage6-restic
PROM=/var/lib/node_exporter/textfile_collector/tahti_backup_vimage6.prom
log() { echo "[$(date -u +%FT%TZ)] $*"; }
mkdir -p "$DEST" && chmod 700 /share/disk1/backups
ok=0
if rsync -a --delete -e "ssh -i /root/.ssh/vimage6_pull_ed25519 -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10" jani@192.168.2.105:/ "$DEST/"; then
  ok=1; log "pulled vimage6 restic repo -> $DEST ($(du -sh "$DEST" | cut -f1))"
else
  log "WARNING: pull from vimage6 failed"
fi
newest=$(find "$DEST/snapshots" -type f -printf '%T@\n' 2>/dev/null | sort -n | tail -1)
{
  echo "# HELP tahti_ops_backup_last_success_timestamp_seconds Unix timestamp of the newest local backup file. 0 when unknown."
  echo "# TYPE tahti_ops_backup_last_success_timestamp_seconds gauge"
  echo "tahti_ops_backup_last_success_timestamp_seconds{service=\"vimage6\"} ${newest%.*}"
  echo "# HELP tahti_ops_backup_pull_ok 1 when the last pull of the backup copy succeeded."
  echo "# TYPE tahti_ops_backup_pull_ok gauge"
  echo "tahti_ops_backup_pull_ok{service=\"vimage6\"} $ok"
} > "$PROM.tmp" && mv "$PROM.tmp" "$PROM"
