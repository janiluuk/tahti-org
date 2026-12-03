#!/usr/bin/env bash
# List or remove leaked tahti-restore-test-* containers from interrupted
# backup restore-test runs.
#
#   ./scripts/cleanup-restore-test-containers.sh
#   ./scripts/cleanup-restore-test-containers.sh --rm
set -euo pipefail
[[ -t 2 && -z "${TAHTI_OPS_QUIET:-}" ]] && echo 'hint: tahti-ops backup restore-test cleans these; this script removes leftovers' >&2

ids=$(docker ps -aq --filter "name=tahti-restore-test-" || true)
if [[ -z "${ids}" ]]; then
  echo "No tahti-restore-test-* containers"
  exit 0
fi

echo "Found:"
docker ps -a --filter "name=tahti-restore-test-" --format "table {{.Names}}\t{{.Status}}\t{{.ID}}"

if [[ "${1:-}" == "--rm" ]]; then
  # shellcheck disable=SC2086
  docker rm -f ${ids}
  echo "Removed"
else
  echo "Re-run with --rm to delete"
fi
