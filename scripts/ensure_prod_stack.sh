#!/usr/bin/env bash
#
# Keep the production compose stack running when a deploy leaves containers
# in Created/Exited, or when Loki/logging wedged an earlier up.
#
# Safe to cron every minute on vimage:
#   * * * * * root /srv/tahti/scripts/ensure_prod_stack.sh >>/var/log/tahti-stack-ensure.log 2>&1
#
# Exit 0 when healthy (or already recovering successfully). Exit 1 when the
# API still fails health after a recovery attempt.
#
set -euo pipefail

ROOT="${TAHTI_ROOT:-/srv/tahti}"
cd "$ROOT"

COMPOSE=(docker compose -f infra/docker-compose.stack.yml -f infra/docker-compose.local-logs.yml --profile marketing)
if [[ -f infra/stack.env ]]; then
  COMPOSE+=(--env-file infra/stack.env)
fi

CRITICAL=(postgres redis minio pgbouncer api)

need_up=0
for svc in "${CRITICAL[@]}"; do
  cid="$(${COMPOSE[@]} ps -aq "$svc" 2>/dev/null | head -1 || true)"
  if [[ -z "$cid" ]]; then
    echo "$(date -Is) missing container for ${svc}"
    need_up=1
    continue
  fi
  status="$(docker inspect "$cid" --format '{{.State.Status}}' 2>/dev/null || echo missing)"
  if [[ "$status" != "running" ]]; then
    echo "$(date -Is) ${svc} status=${status} — will compose up"
    need_up=1
  fi
done

if curl -sf -m 3 http://127.0.0.1:15011/health >/dev/null 2>&1; then
  if [[ "$need_up" -eq 0 ]]; then
    exit 0
  fi
  echo "$(date -Is) API answers but critical containers not all running — composing up"
fi

echo "$(date -Is) recovering stack with local json-file logs"
${COMPOSE[@]} up -d --remove-orphans

for i in $(seq 1 40); do
  if curl -sf -m 3 http://127.0.0.1:15011/health >/dev/null 2>&1; then
    echo "$(date -Is) API healthy after ensure"
    exit 0
  fi
  sleep 3
done

echo "$(date -Is) API still unhealthy after ensure" >&2
exit 1
