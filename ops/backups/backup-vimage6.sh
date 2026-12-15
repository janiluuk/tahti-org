#!/bin/bash
# Nightly backup of vimage6's own data into an encrypted restic repo at
# ~/backups/restic; vimage pulls a read-only copy to its /share/disk1.
set -euo pipefail
B=/home/jani/backups
S=$B/staging
log() { echo "[$(date -u +%FT%TZ)] $*"; }
rm -rf "$S" && mkdir -p "$S" && chmod 700 "$S"

log "mariadb dump"
docker exec vimage6-mariadb sh -c 'exec mariadb-dump -uroot -p"$MYSQL_ROOT_PASSWORD" --all-databases --single-transaction --routines --events' | gzip > "$S/mariadb-all.sql.gz"

log "sqlite snapshots (gitea, grafana)"
docker run --rm -v /opt/gitea/gitea/data/gitea:/g -v /opt/monitoring/grafana/data:/gr -v "$S":/out vimage6-backup sh -c \
  'sqlite3 -cmd ".timeout 60000" /g/gitea.db ".backup /out/gitea.db" && sqlite3 -cmd ".timeout 60000" /gr/grafana.db ".backup /out/grafana.db"'

crontab -l > "$S/crontab-jani.txt"
docker ps -a --format '{{.Names}}\t{{.Image}}\t{{.Status}}' > "$S/containers.txt"
for c in $(docker ps -a --format '{{.Names}}'); do docker inspect "$c"; done > "$S/containers-inspect.json"

restic() {
  docker run --rm -e RESTIC_PASSWORD_FILE=/pass -e RESTIC_REPOSITORY=/repo \
    -v "$B/restic.pass":/pass:ro -v "$B/restic":/repo \
    -v /home/jani/infra:/src/infra:ro \
    -v /home/jani/backups/staging:/src/staging:ro \
    -v /opt/gitea:/src/opt-gitea:ro \
    -v /opt/monitoring:/src/opt-monitoring:ro \
    -v /var/lib/docker/volumes:/src/docker-volumes:ro \
    -v /etc:/src/etc:ro \
    -v /home/jani/.ssh:/src/ssh:ro \
    --hostname vimage6 vimage6-backup ionice -c3 restic "$@"
}

[ -f "$B/restic/config" ] || restic init
log "restic backup"
restic backup --tag nightly /src \
  --exclude /src/opt-gitea/gitea/data/gitea/gitea.db \
  --exclude /src/opt-monitoring/grafana/data/grafana.db \
  --exclude /src/opt-monitoring/prometheus/data \
  --exclude /src/opt-monitoring/loki/data \
  --exclude '/src/docker-volumes/vimage6_mariadb-data' \
  --exclude '/src/docker-volumes/giggi-ci-*' \
  --exclude '/src/docker-volumes/GITEA-ACTIONS-*' \
  --exclude '/src/docker-volumes/buildx_*' \
  --exclude '/src/docker-volumes/act-toolcache' \
  --exclude '/src/infra/mail/mail-logs' \
  --exclude /src/etc/shadow- --exclude /src/etc/gshadow-
restic forget --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune
if [ "$(date +%u)" = 7 ]; then restic check --read-data-subset 5%; fi
docker run --rm -v "$B/restic":/r -v "$S":/s alpine:3.21 chown -R 1001:1001 /r /s
date +%s > "$B/last-success"
log "done"
