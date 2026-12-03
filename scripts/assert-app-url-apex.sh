#!/usr/bin/env bash
# Fail unless APP_URL is the apex https://tahti.live (SEO / OG hosts).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${1:-${ROOT}/infra/stack.env}"
if [[ ! -f "$ENV_FILE" ]]; then
  echo "missing $ENV_FILE" >&2
  exit 1
fi
# shellcheck disable=SC1090
set -a
# Only pull APP_URL lines; do not source the whole secrets file.
url=$(grep -E '^APP_URL=' "$ENV_FILE" | tail -1 | cut -d= -f2- | tr -d '"' | tr -d "'")
set +a
if [[ "$url" != "https://tahti.live" ]]; then
  echo "APP_URL must be https://tahti.live (got: ${url:-empty})" >&2
  exit 1
fi
echo "APP_URL ok: $url"
