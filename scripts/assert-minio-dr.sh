#!/usr/bin/env bash
# Read-only MinIO DR assert: is the offsite DR alias configured, and do the
# local disk mirror and the DR copy still match the primary bucket counts?
#
# Usage:
#   ./scripts/assert-minio-dr.sh              # report; exit 0 unless --strict
#   ./scripts/assert-minio-dr.sh --strict     # exit 1 on any missing alias or count drift
#   ./scripts/assert-minio-dr.sh --dry-run    # print what would be checked, run nothing
#
# Env: SRC_ALIAS (tahti), DST_ALIAS (tahti-dr), LOCAL_MIRROR_DIR, MIRROR_BUCKETS
#      (default: tahti audio covers recordings — not hls-live), DRIFT_PERCENT (1),
#      MC_BIN (mc), REQUIRED_APP_BUCKETS (default: tahti)
#
# Nothing here writes to MinIO or the mirror; backup.sh minio does the copying.

set -euo pipefail
[[ -t 2 && -z "${TAHTI_OPS_QUIET:-}" ]] && echo 'hint: tahti-ops check minio-dr (tahti-player) wraps this script' >&2; export TAHTI_OPS_QUIET=1

STRICT=0
DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --strict) STRICT=1 ;;
    --dry-run) DRY_RUN=1 ;;
    -h | --help)
      sed -n 2,13p "$0"
      exit 0
      ;;
    *)
      echo "unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

SRC_ALIAS="${SRC_ALIAS:-tahti}"
DST_ALIAS="${DST_ALIAS:-tahti-dr}"
LOCAL_MIRROR_DIR="${LOCAL_MIRROR_DIR:-/share/disk2/tahti-backups/minio-mirror}"
MIRROR_BUCKETS="${MIRROR_BUCKETS:-tahti audio covers recordings}"
REQUIRED_APP_BUCKETS="${REQUIRED_APP_BUCKETS:-tahti}"
DRIFT_PERCENT="${DRIFT_PERCENT:-1}"
MC_BIN="${MC_BIN:-mc}"

problems=0
note() { echo "ok:   $*"; }
warn() {
  echo "warn: $*"
  problems=$((problems + 1))
}

if [[ "$DRY_RUN" == 1 ]]; then
  echo "dry-run: would check mc alias '$DST_ALIAS' exists"
  echo "dry-run: would require app buckets in MIRROR_BUCKETS: $REQUIRED_APP_BUCKETS"
  for bucket in $MIRROR_BUCKETS; do
    echo "dry-run: would compare $SRC_ALIAS/$bucket with $LOCAL_MIRROR_DIR/$bucket and $DST_ALIAS/$bucket (drift <= ${DRIFT_PERCENT}%)"
  done
  exit 0
fi

for required in $REQUIRED_APP_BUCKETS; do
  found=0
  for bucket in $MIRROR_BUCKETS; do
    if [[ "$bucket" == "$required" ]]; then
      found=1
      break
    fi
  done
  if [[ "$found" == 1 ]]; then
    note "MIRROR_BUCKETS includes required app bucket '$required'"
  else
    warn "MIRROR_BUCKETS missing required app bucket '$required' (media would not be mirrored)"
  fi
done

if ! command -v "$MC_BIN" >/dev/null 2>&1; then
  echo "mc not found (set MC_BIN)" >&2
  exit 2
fi

count_remote() { "$MC_BIN" ls --recursive "$1/$2/" 2>/dev/null | wc -l | tr -d ' '; }
count_local() {
  if [[ -d "$1" ]]; then find "$1" -type f | wc -l | tr -d ' '; else echo -1; fi
}

within_drift() {
  local primary="$1" copy="$2"
  [[ "$primary" -eq 0 ]] && return 0
  local slack=$((primary * DRIFT_PERCENT / 100 + 1))
  [[ "$copy" -ge $((primary - slack)) && "$copy" -le $((primary + slack)) ]]
}

has_dr=0
if "$MC_BIN" alias list 2>/dev/null | grep -qx "$DST_ALIAS"; then
  has_dr=1
  note "DR alias '$DST_ALIAS' configured"
else
  warn "DR alias '$DST_ALIAS' not configured (offsite mirror is skipped)"
fi

for bucket in $MIRROR_BUCKETS; do
  primary="$(count_remote "$SRC_ALIAS" "$bucket")"
  local_count="$(count_local "$LOCAL_MIRROR_DIR/$bucket")"
  if [[ "$local_count" -lt 0 ]]; then
    warn "$bucket: local mirror $LOCAL_MIRROR_DIR/$bucket missing"
  elif within_drift "$primary" "$local_count"; then
    note "$bucket: local mirror $local_count of $primary objects"
  else
    warn "$bucket: local mirror has $local_count objects, primary $primary"
  fi
  if [[ "$has_dr" == 1 ]]; then
    dr_count="$(count_remote "$DST_ALIAS" "$bucket")"
    if within_drift "$primary" "$dr_count"; then
      note "$bucket: DR copy $dr_count of $primary objects"
    else
      warn "$bucket: DR copy has $dr_count objects, primary $primary"
    fi
  fi
done

if [[ "$problems" -gt 0 ]]; then
  echo "$problems problem(s)"
  [[ "$STRICT" == 1 ]] && exit 1
fi
exit 0
