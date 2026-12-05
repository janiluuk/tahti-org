#!/usr/bin/env bash
# Read-only assert: cdn.tahti.live serves content-hashed images (originals such
# as avatars/<user>/avatar-<nanoid>.png and their .wNNN.webp renditions) with
# "Cache-Control: public, max-age=31536000, immutable". Fails when the header
# is missing, not public, not immutable, or max-age is under one year.
#
# Usage:
#   ./scripts/assert-cdn-cache-control.sh URL [URL...]
#   CDN_ASSET_URLS="URL URL" ./scripts/assert-cdn-cache-control.sh
#   ./scripts/assert-cdn-cache-control.sh --dry-run
#
# URLs must be hashed image objects (original or .wNNN.webp). Never point it at
# waveforms, HLS playlists or other keys that are overwritten in place.
#
# Env: CURL_BIN (curl), MIN_MAX_AGE (31536000)
#
# The live edge is openresty on vimage and is not in this repo; the Caddyfile
# cdn.tahti.live block mirrors the rule. Runbook: ops/cdn-cache-control.md

set -euo pipefail

CURL_BIN="${CURL_BIN:-curl}"
MIN_MAX_AGE="${MIN_MAX_AGE:-31536000}"

urls=()
case "${1:-}" in
  -h | --help)
    sed -n 2,16p "$0"
    exit 0
    ;;
  --dry-run)
    echo "dry-run: would run '$CURL_BIN -sI <url>' and require Cache-Control: public, immutable, max-age>=$MIN_MAX_AGE"
    exit 0
    ;;
esac
if [[ $# -gt 0 ]]; then
  urls=("$@")
elif [[ -n "${CDN_ASSET_URLS:-}" ]]; then
  read -r -a urls <<<"$CDN_ASSET_URLS"
fi
if [[ ${#urls[@]} -eq 0 ]]; then
  echo "usage: $0 URL [URL...] (a hashed cdn.tahti.live image, e.g. an .w640.webp)" >&2
  exit 2
fi
command -v "$CURL_BIN" >/dev/null 2>&1 || {
  echo "curl not found (set CURL_BIN)" >&2
  exit 2
}

fail=0
for url in "${urls[@]}"; do
  headers="$("$CURL_BIN" -sSI --max-time 20 "$url" 2>&1)" || {
    echo "FAIL $url: request failed: $headers" >&2
    fail=1
    continue
  }
  status="$(head -n1 <<<"$headers" | tr -d '\r' | awk '{print $2}')"
  if [[ "$status" != 200 ]]; then
    echo "FAIL $url: HTTP ${status:-?} (need an existing object, 200)" >&2
    fail=1
    continue
  fi
  value="$(tr -d '\r' <<<"$headers" | awk -F': *' 'tolower($1) == "cache-control" { v = v (v ? ", " : "") $2 } END { print v }')"
  if [[ -z "$value" ]]; then
    echo "FAIL $url: no Cache-Control header (see ops/cdn-cache-control.md)" >&2
    fail=1
    continue
  fi
  lower="$(tr 'A-Z' 'a-z' <<<"$value")"
  max_age="$(grep -oE 'max-age=[0-9]+' <<<"$lower" | head -n1 | cut -d= -f2 || true)"
  problems=()
  grep -qE '(^|[ ,])public([ ,]|$)' <<<"$lower" || problems+=("not public")
  grep -qE '(^|[ ,])immutable([ ,]|$)' <<<"$lower" || problems+=("not immutable")
  if [[ -z "$max_age" || "$max_age" -lt "$MIN_MAX_AGE" ]]; then
    problems+=("max-age ${max_age:-missing} < $MIN_MAX_AGE")
  fi
  if [[ ${#problems[@]} -gt 0 ]]; then
    echo "FAIL $url: Cache-Control '$value' ($(IFS=,; echo "${problems[*]}" | sed "s/,/, /g")))" >&2
    fail=1
    continue
  fi
  echo "ok $url: Cache-Control: $value"
done
exit "$fail"
