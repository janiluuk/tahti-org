#!/usr/bin/env bash
#
# Deploy the full Tahti stack to production (vimage, 192.168.2.100), including
# the Tahti Radio Discord bot (sibling repo tahti-radio-discord-bot).
#
# Usage:
#   ./scripts/deploy_prod.sh               # sync, build, up
#   ./scripts/deploy_prod.sh --no-cache    # force full image rebuild
#   ./scripts/deploy_prod.sh --down        # stop the stack on prod
#
# Override targets:
#   DEPLOY_HOST              — SSH host alias (default: vimage → root@192.168.2.100)
#   DEPLOY_PATH              — remote project path (default: /srv/tahti)
#   RADIO_DISCORD_BOT_SRC    — Discord bot checkout (default: ../tahti-radio-discord-bot)
#
set -euo pipefail
[[ -t 2 && -z "${TAHTI_OPS_QUIET:-}" ]] && echo 'hint: tahti-ops deploy stack (tahti-player) wraps this script' >&2; export TAHTI_OPS_QUIET=1

HOST="${DEPLOY_HOST:-vimage}"
REMOTE_PATH="${DEPLOY_PATH:-/srv/tahti}"
RELEASE_VERSION="${RELEASE_VERSION:-$(git rev-parse --short HEAD)}"

NO_CACHE=""
DOWN=""
for arg in "$@"; do
  case "$arg" in
    --no-cache) NO_CACHE=1 ;;
    --down)     DOWN=1 ;;
      -h|--help)  sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

ssh_remote() { ssh "$HOST" "$@"; }

# ── Down ──────────────────────────────────────────────────────────────────────
if [[ -n "$DOWN" ]]; then
  echo "==> Stopping stack on ${HOST}"
  ssh_remote "cd '${REMOTE_PATH}' && docker compose -f infra/docker-compose.stack.yml down --remove-orphans"
  exit 0
fi

# ── Sync ──────────────────────────────────────────────────────────────────────
# infra/stack.env is excluded deliberately: it's gitignored, holds live secrets
# (POSTGRES_PASSWORD etc.), and only the copy already on the remote host is
# authoritative — a stale or different local copy overwriting it here caused a
# full prod outage (Postgres/pgbouncer got recreated with a mismatched password
# once their config-hash changed, well after the sync that had silently swapped
# the secrets file).
echo "==> Syncing code → ${HOST}:${REMOTE_PATH}"
ssh_remote "mkdir -p '${REMOTE_PATH}'"
rsync -az --delete \
  --exclude .git \
  --exclude node_modules \
  --exclude .turbo \
  --exclude .next \
  --exclude dist \
  --exclude 'docs/e2e-screenshots/.seed-output.json' \
  --exclude infra/stack.env \
  --exclude infra/stack.env.backups \
  --exclude 'infra/stack.env.swarm-*' \
  --exclude infra/icecast.xml \
  --exclude infra/icecast-b.xml \
  ./ "${HOST}:${REMOTE_PATH}/"

BOT_SRC=""
if BOT_SRC="$(bash "$ROOT/scripts/radio-discord-bot-src.sh")"; then
  BOT_REMOTE="$(dirname "${REMOTE_PATH}")/tahti-radio-discord-bot"
  echo "==> Syncing Discord bot → ${HOST}:${BOT_REMOTE}"
  ssh_remote "mkdir -p '${BOT_REMOTE}'"
  rsync -az --delete \
    --exclude .git \
    --exclude target \
    --exclude .env \
    --exclude .env.local \
    "${BOT_SRC}/" "${HOST}:${BOT_REMOTE}/"
else
  echo "ERROR: tahti-radio-discord-bot source not found." >&2
  echo "Clone it next to this repo, or set RADIO_DISCORD_BOT_SRC." >&2
  exit 1
fi

# ── Build ─────────────────────────────────────────────────────────────────────
echo "==> Building images on ${HOST}"
BUILD_ARGS=()
[[ -n "$NO_CACHE" ]] && BUILD_ARGS+=(--no-cache)

# `logs` runs the Alloy log shipper. Services log locally (json-file), so
# Loki being down never blocks a container or this deploy.
COMPOSE=(docker compose -f infra/docker-compose.stack.yml --profile marketing --profile logs)
# One compose run at a time on the host: a manual `up` racing a CI deploy left
# every container in Created on 2026-12-04. Waits up to 10 minutes for the lock.
LOCK=(flock -w 600 /srv/tahti/.compose.lock)
if ssh_remote "test -f '${REMOTE_PATH}/infra/stack.env'"; then
  COMPOSE+=(--env-file infra/stack.env)
  echo "==> Using infra/stack.env for SMTP and production overrides"
else
  echo "==> WARN: infra/stack.env not found — outbound mail stays in Mailhog."
  echo "    Copy infra/stack.env.vimage.example → infra/stack.env and set SMTP_PASS (relay via vimage6)."
fi

ssh_remote "cd '${REMOTE_PATH}' && \
  RELEASE_VERSION='${RELEASE_VERSION}' ${LOCK[*]} ${COMPOSE[*]} build ${BUILD_ARGS[*]:-} website api worker orchestrator db-push radio-discord-bot"

# ── Up ────────────────────────────────────────────────────────────────────────
echo "==> Starting stack on ${HOST}"
ssh_remote "cd '${REMOTE_PATH}' && \
  RELEASE_VERSION='${RELEASE_VERSION}' ${LOCK[*]} ${COMPOSE[*]} up -d --remove-orphans"

# Recreate can leave critical services in Created if the session dies mid-start,
# or `ps -aq | head -1` can pick a stale Created container while a newer one
# is already running. Prefer a running id; if only Created, start that service.
echo "==> Checking critical containers are running..."
ssh_remote "cd '${REMOTE_PATH}' && \
  for svc in postgres redis minio pgbouncer api; do
    cid=\$(${COMPOSE[*]} ps -q --status running \"\$svc\" 2>/dev/null | head -1)
    if [[ -z \"\$cid\" ]]; then
      echo \"WARN: \$svc not running yet — starting…\" >&2
      ${LOCK[*]} ${COMPOSE[*]} up -d --no-deps \"\$svc\"
      cid=\$(${COMPOSE[*]} ps -q --status running \"\$svc\" 2>/dev/null | head -1)
    fi
    status=\$(docker inspect \"\$cid\" --format '{{.State.Status}}' 2>/dev/null || echo missing)
    if [[ \"\$status\" != running ]]; then
      echo \"ERROR: \$svc status=\$status after compose up\" >&2
      ${COMPOSE[*]} ps -a \"\$svc\" >&2 || true
      exit 1
    fi
  done
  echo '✓ critical containers running'"

# ── Health ────────────────────────────────────────────────────────────────────
echo "==> Waiting for API health..."
ssh_remote "ok=0
for i in \$(seq 1 40); do
  if curl -sf -m 3 http://127.0.0.1:15011/health >/dev/null 2>&1; then
    echo '✓ API healthy'
    ok=1
    break
  fi
  sleep 3
done
if [[ \"\$ok\" != 1 ]]; then
  echo 'ERROR: API failed health check after deploy' >&2
  exit 1
fi"

echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "  Tahti stack deployed on ${HOST}"
echo "  API:  http://${HOST}:15011/health"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
