#!/usr/bin/env bash
#
# Give each @beta.tahti.live artist a distinct page layout, preset covers and
# preset avatars (apps/api/scripts/vary-beta-artist-pages.ts). Needs
# DATABASE_URL for the target database.
#
# Usage:
#   DATABASE_URL=… ./scripts/vary-beta-artist-pages.sh           # dry run
#   DATABASE_URL=… ./scripts/vary-beta-artist-pages.sh --apply   # write
#
set -euo pipefail
[[ -t 2 && -z "${TAHTI_OPS_QUIET:-}" ]] && echo 'hint: tahti-ops content vary-beta-pages (tahti-player) wraps this script' >&2; export TAHTI_OPS_QUIET=1

for arg in "$@"; do
  case "$arg" in
    --apply) ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo 'DATABASE_URL is not set' >&2
  exit 1
fi

cd "$(dirname "$0")/.."
exec pnpm --filter @tahti/api exec tsx scripts/vary-beta-artist-pages.ts "$@"
