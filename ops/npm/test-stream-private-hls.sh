#!/usr/bin/env bash
# Runs ops/npm/stream-private-hls.conf.template in a throwaway nginx against
# stub MinIO and API servers and checks PUBLIC, PRIVATE, signed and cached paths.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
NGINX_PORT="${NGINX_PORT:-18080}"
MINIO_PORT="${MINIO_PORT:-18900}"
API_PORT="${API_PORT:-18901}"
NAME="tahti-hls-edge-test-$$"

cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  [[ -n "${STUB_PID:-}" ]] && kill "$STUB_PID" 2>/dev/null || true
  rm -rf "$WORK"
}
trap cleanup EXIT

cat > "$WORK/stubs.py" <<PY
import http.server, threading, urllib.parse
hits = {}
class Minio(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        body = ("minio:" + self.path).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
class Api(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def reply(self, code, body):
        b = body.encode(); self.send_response(code); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == "/_hits":
            return self.reply(200, str(hits.get("auth", 0)))
        if self.headers.get("Authorization") != "Bearer test-internal-secret":
            return self.reply(403, "forbidden")
        uri = urllib.parse.urlsplit(self.headers.get("X-Forwarded-Uri", ""))
        signed = "md5=good" in uri.query
        allowed = not uri.path.startswith("/priv/") or signed
        if path == "/internal/hls-auth":
            hits["auth"] = hits.get("auth", 0) + 1
            return self.reply(200 if allowed else 403, "ok" if allowed else "unsigned")
        if path == "/internal/hls-playlist":
            return self.reply(200 if allowed else 403, "#EXTM3U\nseg1.ts?md5=good&expires=9\n" if allowed else "unsigned")
        self.reply(404, "nope")
for port, handler in (($MINIO_PORT, Minio), ($API_PORT, Api)):
    s = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    threading.Thread(target=s.serve_forever, daemon=True).start()
threading.Event().wait()
PY
python3 "$WORK/stubs.py" &
STUB_PID=$!

sed -e "s#__API__#127.0.0.1:${API_PORT}#g" -e "s#__MINIO__#127.0.0.1:${MINIO_PORT}#g" \
  -e "s#__INTERNAL_SECRET__#test-internal-secret#g" \
  "$HERE/stream-private-hls.conf.template" > "$WORK/snippet.conf"

cat > "$WORK/nginx.conf" <<NGX
events {}
http {
  proxy_cache_path /tmp/cache levels=1:2 keys_zone=public-cache:5m max_size=16m;
  server {
    listen ${NGINX_PORT};
    include /work/snippet.conf;
    location / {
      rewrite ^/(.*)\$ /hls-live/\$1 break;
      proxy_pass http://127.0.0.1:${MINIO_PORT};
    }
  }
}
NGX

docker run -d --rm --name "$NAME" --network host -v "$WORK:/work:ro" nginx:alpine \
  nginx -c /work/nginx.conf -g 'daemon off;' >/dev/null
for _ in $(seq 1 50); do curl -s -o /dev/null "http://127.0.0.1:${NGINX_PORT}/" && break; sleep 0.2; done

fail=0
check() {
  local name="$1" url="$2" want_code="$3" want_body="$4"
  local out code body
  out="$(curl -s -w '\n%{http_code}' "http://127.0.0.1:${NGINX_PORT}${url}")"
  code="${out##*$'\n'}"
  body="${out%$'\n'*}"
  if [[ "$code" == "$want_code" && "$body" == *"$want_body"* ]]; then
    echo "ok   $name"
  else
    echo "FAIL $name: $code $body"
    fail=1
  fi
}

check "public playlist from MinIO" /pub/index.m3u8 200 "minio:/hls-live/pub/index.m3u8"
check "public segment from MinIO" /pub/seg1.ts 200 "minio:/hls-live/pub/seg1.ts"
check "private playlist unsigned" /priv/index.m3u8 403 ""
check "private segment unsigned" /priv/seg1.ts 403 ""
check "private playlist signed via API" "/priv/index.m3u8?md5=good&expires=9" 200 "seg1.ts?md5=good"
before="$(curl -s "http://127.0.0.1:${API_PORT}/_hits")"
check "private segment signed" "/priv/seg1.ts?md5=good&expires=9" 200 "minio:/hls-live/priv/seg1.ts"
check "private segment signed, same scope" "/priv/seg2.ts?md5=good&expires=9" 200 "minio:/hls-live/priv/seg2.ts"
check "private segment signed, same scope again" "/priv/seg3.ts?md5=good&expires=9" 200 "minio:/hls-live/priv/seg3.ts"
after="$(curl -s "http://127.0.0.1:${API_PORT}/_hits")"
if [[ $((after - before)) -eq 1 ]]; then
  echo "ok   auth cached per stream directory and signature"
else
  echo "FAIL auth cache: $((after - before)) API calls for three segments"
  fail=1
fi
acao="$(curl -s -D - -o /dev/null "http://127.0.0.1:${NGINX_PORT}/priv/index.m3u8?md5=good&expires=9" | tr -d '\r' | grep -i '^access-control-allow-origin:' || true)"
if [[ "$acao" == *"*"* ]]; then echo "ok   signed playlist sends CORS"; else echo "FAIL signed playlist CORS"; fail=1; fi

exit "$fail"
