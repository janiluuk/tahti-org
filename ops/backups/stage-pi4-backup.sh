#!/bin/bash
# Nightly: copies pi4's app configs and database dumps into ~/backup-staging,
# which vimage pulls read-only and keeps in an encrypted restic repo.
set -euo pipefail
S=/home/jani/backup-staging
log() { echo "[$(date -u +%FT%TZ)] $*"; }
mkdir -p "$S/db" && chmod 700 "$S"
for c in mariadb-old; do
  if docker ps --format '{{.Names}}' | grep -qx "$c"; then
    log "dump $c"
    if docker exec "$c" sh -c 'mariadb-dump -uroot -p"$MYSQL_ROOT_PASSWORD" --all-databases --single-transaction --routines --events' | gzip > "$S/db/$c.sql.gz.tmp"; then
      mv "$S/db/$c.sql.gz.tmp" "$S/db/$c.sql.gz"
    else
      log "WARNING: dump of $c failed"; rm -f "$S/db/$c.sql.gz.tmp"
    fi
  fi
done
if docker ps --format '{{.Names}}' | grep -qx photoprism; then
  log "dump photoprism"
  if docker exec photoprism printenv PHOTOPRISM_DATABASE_PASSWORD |
    docker exec -i photoprism-mariadb-1 sh -c 'read -r MYSQL_PWD; export MYSQL_PWD; exec mariadb-dump -uphotoprism --single-transaction --routines --events photoprism' |
    gzip > "$S/db/photoprism.sql.gz.tmp"; then
    mv "$S/db/photoprism.sql.gz.tmp" "$S/db/photoprism.sql.gz"
  else
    log "WARNING: dump of photoprism failed"; rm -f "$S/db/photoprism.sql.gz.tmp"
  fi
fi
log "sync configs"
docker run --rm \
  -v /portainer/Files/AppData/Config:/src/appdata:ro \
  -v /opt:/src/opt:ro \
  -v /etc:/src/etc:ro \
  -v "$S":/dst alpine:3.21 sh -c '
    apk add -q --no-cache rsync >/dev/null &&
    rsync -a --delete \
      --exclude "/appdata/prometheus/" --exclude "/appdata/netdata/" \
      --exclude "/appdata/nginx-proxy-manager/data/logs/" \
      --exclude "pihole-FTL.db*" --exclude "/appdata/Mariadb/" \
      --exclude "/opt/WidevineCdm/" --exclude "*.log" --exclude "*.log.[0-9]*" \
      --exclude "/opt/homeassistant/data/home-assistant_v2.db*" \
      /src/ /dst/files/
    rc=$?
    chown -R 1000:1000 /dst
    case $rc in 0 | 23 | 24) exit 0 ;; *) exit $rc ;; esac'
crontab -l > "$S/crontab-jani.txt" 2>/dev/null || true
docker ps -a --format '{{.Names}}\t{{.Image}}\t{{.Status}}' > "$S/containers.txt"
for c in $(docker ps -a --format '{{.Names}}'); do docker inspect "$c"; done > "$S/containers-inspect.json"
date +%s > "$S/staged-at"
log "done ($(du -sh "$S" | cut -f1))"
