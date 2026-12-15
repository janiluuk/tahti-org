#!/usr/bin/env bash
# Backup for the other product stacks living under /srv on vimage — sparkki.fi
# and giggi.fi — mirroring scripts/backup.sh's pattern in the tahti repo
# (local disk copy on /share/disk2 as the primary safety net, then an
# off-host push to vimage6 over the same restricted rrsync key). Lives
# host-side (not in any product's git tree) since it spans multiple
# unrelated codebases.
#
# Usage:
#   ./backup-other-services.sh           # same as: all
#   ./backup-other-services.sh sparkki
#   ./backup-other-services.sh giggi
#   ./backup-other-services.sh status
#
# Cron: see /etc/cron.d/other-services-backup

set -euo pipefail

CMD="${1:-all}"
LOCAL_ROOT="/share/disk2/other-services-backups"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
VIMAGE6_HOST="${VIMAGE6_BACKUP_HOST:-jani@192.168.2.105}"
VIMAGE6_KEY="${VIMAGE6_BACKUP_KEY:-/root/.ssh/vimage6_backup_ed25519}"
VIMAGE6_REMOTE_ROOT="${VIMAGE6_BACKUP_ROOT:-}"
TEXTFILE_DIR="${TEXTFILE_COLLECTOR_DIR:-/var/lib/node_exporter/textfile_collector}"

log_ts() { date -u +%Y-%m-%dT%H:%M:%SZ; }

push_remote() {
  local host="$1" key="$2" remote_root="$3" label="$4" local_dir="$5" remote_subdir="$6"
  if [[ -z "$host" || ! -f "$key" ]]; then
    echo "[$(log_ts)] [$label] WARNING: not configured (host/key missing) — skipping push"
    return 0
  fi
  local ssh_opts="ssh -i ${key} -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10"
  local result
  if result=$(rsync -az -e "$ssh_opts" "${local_dir}/" "${host}:${remote_root:+${remote_root}/}${remote_subdir}/" 2>&1); then
    echo "[$(log_ts)] [$label] synced ${local_dir} -> ${host}:${remote_root}/${remote_subdir}/"
  else
    echo "[$(log_ts)] [$label] WARNING: push failed: $result"
  fi
}

# Exposes latest-backup date+size to Prometheus via node_exporter's textfile
# collector — same metric family as scripts/backup.sh's write_textfile_metrics
# in the tahti repo, just called per-service here. Atomic write (tmp + mv).
write_textfile_metrics() {
  local service="$1" pg_dir="$2"
  shift 2
  local extra_dirs=("$@")
  [[ -d "$TEXTFILE_DIR" ]] || return 0

  local latest_file latest_ts latest_size total_size tmp
  latest_file=$(find "$pg_dir" -maxdepth 1 -name '*.sql.gz' -printf '%T@ %p\n' 2>/dev/null \
    | sort -n | tail -1 | cut -d' ' -f2-)
  latest_ts=0
  latest_size=0
  [[ -n "$latest_file" ]] && latest_ts=$(stat -c %Y "$latest_file" 2>/dev/null || echo 0)
  [[ -n "$latest_file" ]] && latest_size=$(stat -c %s "$latest_file" 2>/dev/null || echo 0)
  total_size=$(du -sb "$pg_dir" "${extra_dirs[@]}" 2>/dev/null | awk '{s+=$1} END {print s+0}')

  tmp="${TEXTFILE_DIR}/tahti_backup_${service}.prom.$$"
  cat > "$tmp" <<EOF
# HELP tahti_ops_backup_last_success_timestamp_seconds Unix timestamp of the newest local backup file. 0 when unknown.
# TYPE tahti_ops_backup_last_success_timestamp_seconds gauge
tahti_ops_backup_last_success_timestamp_seconds{service="${service}"} ${latest_ts}
# HELP tahti_ops_backup_size_bytes Size of the newest primary backup file (Postgres dump), in bytes.
# TYPE tahti_ops_backup_size_bytes gauge
tahti_ops_backup_size_bytes{service="${service}"} ${latest_size}
# HELP tahti_ops_backup_total_size_bytes Total on-disk size of this service's local backup directory (dump + mirrored data), in bytes.
# TYPE tahti_ops_backup_total_size_bytes gauge
tahti_ops_backup_total_size_bytes{service="${service}"} ${total_size}
EOF
  mv -f "$tmp" "${TEXTFILE_DIR}/tahti_backup_${service}.prom"
}

backup_sparkki() {
  local LOG="[$(log_ts)] [sparkki]"
  local pg_dir="${LOCAL_ROOT}/sparkki/pg"
  local data_dir="${LOCAL_ROOT}/sparkki/data"
  local date file
  date=$(date -u +%Y%m%d-%H%M%S)
  file="${pg_dir}/${date}.sql.gz"

  mkdir -p "$pg_dir" "$data_dir"

  local container
  container=$(docker ps -qf "name=sparkki-db-1" | head -1)
  if [[ -z "$container" ]]; then
    echo "$LOG ERROR: sparkki-db-1 container not running" >&2
  else
    # Container actually serves database "vire" (compose default "sparkki" was
    # overridden) — confirmed against the running container, not just .env.
    echo "$LOG dumping db 'vire' from $container -> $file"
    docker exec "$container" pg_dump -U postgres --no-password --no-acl --no-owner vire \
      | gzip -9 > "$file"
    [[ -s "$file" ]] || echo "$LOG ERROR: dump is empty" >&2
  fi

  echo "$LOG mirroring /srv/sparkki/data -> $data_dir"
  rsync -az --delete /srv/sparkki/data/ "$data_dir/" 2>&1 | sed "s/^/$LOG /"

  find "$pg_dir" -maxdepth 1 -name '*.sql.gz' -mtime "+${RETENTION_DAYS}" -delete

  push_remote "$VIMAGE6_HOST" "$VIMAGE6_KEY" "$VIMAGE6_REMOTE_ROOT" "sparkki-vimage6" "$pg_dir" "sparkki/pg"
  push_remote "$VIMAGE6_HOST" "$VIMAGE6_KEY" "$VIMAGE6_REMOTE_ROOT" "sparkki-vimage6" "$data_dir" "sparkki/data"
  write_textfile_metrics "sparkki" "$pg_dir" "$data_dir"
}

backup_giggi() {
  local LOG="[$(log_ts)] [giggi]"
  local pg_dir="${LOCAL_ROOT}/giggi/pg"
  local uploads_dir="${LOCAL_ROOT}/giggi/uploads"
  local date file
  date=$(date -u +%Y%m%d-%H%M%S)
  file="${pg_dir}/${date}.sql.gz"

  mkdir -p "$pg_dir" "$uploads_dir"

  local container
  container=$(docker ps -qf "name=giggi-db-1" | head -1)
  if [[ -z "$container" ]]; then
    echo "$LOG ERROR: giggi-db-1 container not running" >&2
  else
    # Role is "giggi", not "postgres" — confirmed against the running container.
    echo "$LOG dumping db 'giggi' from $container -> $file"
    docker exec "$container" pg_dump -U giggi --no-password --no-acl --no-owner giggi \
      | gzip -9 > "$file"
    [[ -s "$file" ]] || echo "$LOG ERROR: dump is empty" >&2
  fi

  echo "$LOG mirroring /srv/giggi/data/uploads -> $uploads_dir"
  rsync -az --delete /srv/giggi/data/uploads/ "$uploads_dir/" 2>&1 | sed "s/^/$LOG /"

  find "$pg_dir" -maxdepth 1 -name '*.sql.gz' -mtime "+${RETENTION_DAYS}" -delete

  push_remote "$VIMAGE6_HOST" "$VIMAGE6_KEY" "$VIMAGE6_REMOTE_ROOT" "giggi-vimage6" "$pg_dir" "giggi/pg"
  push_remote "$VIMAGE6_HOST" "$VIMAGE6_KEY" "$VIMAGE6_REMOTE_ROOT" "giggi-vimage6" "$uploads_dir" "giggi/uploads"
  write_textfile_metrics "giggi" "$pg_dir" "$uploads_dir"
}

backup_status() {
  for svc in sparkki giggi; do
    local dir="${LOCAL_ROOT}/${svc}/pg"
    local newest
    newest=$(find "$dir" -maxdepth 1 -name '*.sql.gz' -newer /dev/null 2>/dev/null | sort | tail -1 || true)
    if [[ -z "$newest" ]]; then
      echo "${svc}_backup_age_hours=missing"
      continue
    fi
    local age
    age=$(awk -v mtime="$(stat -c %Y "$newest")" 'BEGIN { print (systime() - mtime) / 3600 }')
    echo "${svc}_backup_age_hours=${age}"
  done
}

case "$CMD" in
  sparkki) backup_sparkki ;;
  giggi) backup_giggi ;;
  status) backup_status ;;
  all)
    echo "[$(log_ts)] Starting other-services backup (sparkki + giggi)"
    backup_sparkki
    backup_giggi
    echo "[$(log_ts)] Complete"
    ;;
  *)
    echo "Unknown command: $CMD (try: all, sparkki, giggi, status)" >&2
    exit 1
    ;;
esac
