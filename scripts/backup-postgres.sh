#!/usr/bin/env bash
# @deprecated Use: ./scripts/backup.sh postgres
[[ -t 2 && -z "${TAHTI_OPS_QUIET:-}" ]] && echo 'hint: tahti-ops backup postgres (tahti-player) wraps this script' >&2; export TAHTI_OPS_QUIET=1
exec "$(cd "$(dirname "$0")" && pwd)/backup.sh" postgres "$@"
