#!/bin/bash
# Copies the ingest-icecast.tahti.live certificate from the NPM host to the stack host
# and restarts the stunnel container only when the certificate changed.
#
# Run from a machine that can ssh to both hosts (BatchMode, key auth). Schedule it weekly.
#
# Env overrides:
#   SRC_HOST        NPM host              (default pi4.local)
#   NPM_CERT_DIR    cert dir on NPM host  (default /etc/letsencrypt/live/npm-162)
#   DST_HOST        stack host            (default 192.168.2.100)
#   DST_DIR         cert dir on stack     (default /home/jani/icecast-tls)
#   TLS_CONTAINER   stunnel container     (default icecast-tls)
set -euo pipefail

SRC_HOST=${SRC_HOST:-pi4.local}
NPM_CERT_DIR=${NPM_CERT_DIR:-/etc/letsencrypt/live/npm-162}
DST_HOST=${DST_HOST:-192.168.2.100}
DST_DIR=${DST_DIR:-/home/jani/icecast-tls}
TLS_CONTAINER=${TLS_CONTAINER:-icecast-tls}

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

ssh -o BatchMode=yes "$SRC_HOST" "docker exec nginx-proxy-manager-sqlite cat $NPM_CERT_DIR/fullchain.pem" > "$TMP/fullchain.pem"
ssh -o BatchMode=yes "$SRC_HOST" "docker exec nginx-proxy-manager-sqlite cat $NPM_CERT_DIR/privkey.pem" > "$TMP/privkey.pem"

openssl x509 -in "$TMP/fullchain.pem" -noout -checkend 0 > /dev/null
openssl pkey -in "$TMP/privkey.pem" -noout > /dev/null

local_sum=$(cat "$TMP/fullchain.pem" "$TMP/privkey.pem" | openssl dgst -sha256 | awk '{print $NF}')
remote_sum=$(ssh -o BatchMode=yes "$DST_HOST" "cat $DST_DIR/fullchain.pem $DST_DIR/privkey.pem 2>/dev/null | openssl dgst -sha256 | awk '{print \$NF}'" || true)

if [ "$local_sum" = "$remote_sum" ]; then
  echo "icecast-cert-sync: unchanged"
  exit 0
fi

ssh -o BatchMode=yes "$DST_HOST" "cat > $DST_DIR/fullchain.pem" < "$TMP/fullchain.pem"
ssh -o BatchMode=yes "$DST_HOST" "cat > $DST_DIR/privkey.pem && chmod 600 $DST_DIR/privkey.pem" < "$TMP/privkey.pem"
ssh -o BatchMode=yes "$DST_HOST" "docker restart $TLS_CONTAINER > /dev/null"
echo "icecast-cert-sync: updated and restarted $TLS_CONTAINER"
