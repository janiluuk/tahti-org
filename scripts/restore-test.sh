#!/usr/bin/env bash
# @deprecated Use: ./scripts/backup.sh restore-test
[[ -t 2 && -z "${TAHTI_OPS_QUIET:-}" ]] && echo 'hint: tahti-ops backup restore-test (tahti-player) wraps this script' >&2; export TAHTI_OPS_QUIET=1
exec "$(cd "$(dirname "$0")" && pwd)/backup.sh" restore-test "$@"
