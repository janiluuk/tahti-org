#!/usr/bin/env bash
# Read-only assert: the tahti bucket's CORS rules let the browser crop editor
# upload originals with a presigned PUT and read them back (GET/HEAD, ETag
# exposed). Compares the live rules to infra/stack/minio-cors-tahti.xml.
#
# Usage:
#   ./scripts/assert-minio-cors.sh              # uses alias/bucket tahti/tahti
#   ./scripts/assert-minio-cors.sh --dry-run    # print the check, run nothing
#
# Env: MINIO_TARGET (tahti/tahti), MC_BIN (mc)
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

live="$("$MC_BIN" cors get "$MINIO_TARGET" 2>&1)" || {
  echo "no CORS rules on $MINIO_TARGET: $live" >&2
  echo "apply: $MC_BIN cors set $MINIO_TARGET infra/stack/minio-cors-tahti.xml" >&2
  echo "note: MinIO CE may reject PutBucketCors; edge CORS (cdn/openresty) may still cover reads" >&2
  exit 1
}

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
