#!/usr/bin/env bash
# Read-only assert: the tahti bucket's CORS rules let the browser crop editor
# upload originals with a presigned PUT and read them back (GET/HEAD, ETag
# exposed). Compares the live rules to infra/stack/minio-cors-tahti.xml.
#
# Usage:
#   ./scripts/assert-minio-cors.sh              # uses alias/bucket tahti/tahti
#   ./scripts/assert-minio-cors.sh --dry-run    # print the check, run nothing
#
# Env: MINIO_TARGET (tahti/tahti), MC_BIN (mc), CORS_CHECK_URL (an object
# URL on the public endpoint), CORS_CHECK_ORIGIN (https://tahti.live)
#
# MinIO CE answers CORS from its global setting and has no bucket rules; when
# the bucket has none, a live preflight (PUT) and GET (ETag exposed) against
# CORS_CHECK_URL decides instead.
#
# To apply the rules: mc cors set tahti/tahti infra/stack/minio-cors-tahti.xml
# (compose minio-init and scripts/init-minio-buckets.sh try this; both are
# best-effort because MinIO CE may return "functionality that is not implemented").

set -euo pipefail
[[ -t 2 && -z "${TAHTI_OPS_QUIET:-}" ]] && echo 'hint: tahti-ops check minio-cors (tahti-player) wraps this script' >&2; export TAHTI_OPS_QUIET=1

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
RULES_FILE="$SCRIPT_DIR/../infra/stack/minio-cors-tahti.xml"
MINIO_TARGET="${MINIO_TARGET:-tahti/tahti}"
MC_BIN="${MC_BIN:-mc}"
REQUIRED_METHODS=(GET PUT HEAD POST)
REQUIRED_EXPOSE=(ETag)

case "${1:-}" in
  --dry-run)
    echo "dry-run: would run '$MC_BIN cors get $MINIO_TARGET' and require methods: ${REQUIRED_METHODS[*]}, exposed headers: ${REQUIRED_EXPOSE[*]}"
    echo "dry-run: expected rules live in $RULES_FILE"
    exit 0
    ;;
  -h | --help)
    sed -n 2,15p "$0"
    exit 0
    ;;
  "") ;;
  *)
    echo "unknown option: $1" >&2
    exit 2
    ;;
esac

[[ -f "$RULES_FILE" ]] || {
  echo "missing $RULES_FILE" >&2
  exit 2
}
command -v "$MC_BIN" >/dev/null 2>&1 || {
  echo "mc not found (set MC_BIN)" >&2
  exit 2
}

live_check() {
  local url="${CORS_CHECK_URL:-}" origin="${CORS_CHECK_ORIGIN:-https://tahti.live}" pre get
  [[ -n "$url" ]] || return 2
  pre="$(curl -s -o /dev/null -D - -X OPTIONS -H "Origin: $origin" -H 'Access-Control-Request-Method: PUT' -H 'Access-Control-Request-Headers: content-type' "$url")"
  get="$(curl -s -o /dev/null -D - -H "Origin: $origin" "$url")"
  grep -qiE "^access-control-allow-methods:.*PUT" <<<"$pre" &&
    grep -qiE "^access-control-allow-origin: ($origin|\*)" <<<"$pre" &&
    grep -qiE "^access-control-expose-headers:.*(etag|\*)" <<<"$get"
}

live="$("$MC_BIN" cors get "$MINIO_TARGET" 2>&1)" || live=""
if [[ -z "$live" || "$live" == *"No bucket CORS configuration"* ]]; then
  if live_check; then
    echo "CORS ok via the endpoint's global rules: $CORS_CHECK_URL allows PUT from ${CORS_CHECK_ORIGIN:-https://tahti.live} and exposes ETag"
    exit 0
  fi
  echo "no CORS rules on $MINIO_TARGET and no passing live check (set CORS_CHECK_URL to an object URL)" >&2
  echo "apply: $MC_BIN cors set $MINIO_TARGET infra/stack/minio-cors-tahti.xml" >&2
  exit 1
fi

missing=0
for method in "${REQUIRED_METHODS[@]}"; do
  grep -qE "(AllowedMethod>${method}<|\"${method}\")" <<<"$live" || {
    echo "CORS on $MINIO_TARGET lacks method $method" >&2
    missing=1
  }
done
for header in "${REQUIRED_EXPOSE[@]}"; do
  grep -qiE "(ExposeHeader>${header}<|\"${header}\")" <<<"$live" || {
    echo "CORS on $MINIO_TARGET does not expose $header" >&2
    missing=1
  }
done
if [[ "$missing" == 1 ]]; then
  echo "apply: $MC_BIN cors set $MINIO_TARGET infra/stack/minio-cors-tahti.xml" >&2
  exit 1
fi
echo "CORS ok on $MINIO_TARGET (${REQUIRED_METHODS[*]}, exposes ${REQUIRED_EXPOSE[*]})"
