#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Tahti ry <https://tahti.live>
"""Creates username@tahti.live mailboxes on the docker-mailserver host.

Only the Tahti API calls it, over the LAN, with a bearer token. It can add
a mailbox on the one domain and nothing else: no listing, deleting or
password changes.
"""

import hmac
import json
import os
import re
import subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKEN = os.environ["PROVISION_TOKEN"]
DOMAIN = os.environ.get("PROVISION_DOMAIN", "tahti.live")
CONTAINER = os.environ.get("MAILSERVER_CONTAINER", "vimage6-mailserver")
QUOTA = os.environ.get("PROVISION_QUOTA", "1G")
ALLOWED = {ip.strip() for ip in os.environ.get("PROVISION_ALLOWED_IPS", "").split(",") if ip.strip()}
LOCAL = re.compile(r"^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$")
PASSWORD = re.compile(r"^[A-Za-z0-9_-]{24,128}$")


def setup(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["docker", "exec", CONTAINER, "setup", *args],
        capture_output=True,
        text=True,
        timeout=60,
    )


def mailbox_exists(address: str) -> bool:
    listed = setup("email", "list")
    return any(line.split()[1:2] == [address] for line in listed.stdout.splitlines() if line.strip())


class Handler(BaseHTTPRequestHandler):
    def reply(self, status: int, body: dict) -> None:
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self) -> None:
        if ALLOWED and self.client_address[0] not in ALLOWED:
            return self.reply(403, {"error": "forbidden"})
        auth = self.headers.get("authorization", "")
        if not hmac.compare_digest(auth, f"Bearer {TOKEN}"):
            return self.reply(401, {"error": "unauthorized"})
        if self.path != "/mailboxes":
            return self.reply(404, {"error": "not found"})
        try:
            length = min(int(self.headers.get("content-length", "0")), 4096)
            payload = json.loads(self.rfile.read(length))
            local, domain = str(payload["address"]).lower().split("@")
            password = str(payload["password"])
        except (ValueError, KeyError, TypeError):
            return self.reply(400, {"error": "bad request"})
        if domain != DOMAIN or not LOCAL.match(local) or not PASSWORD.match(password):
            return self.reply(400, {"error": "bad request"})
        address = f"{local}@{domain}"
        if mailbox_exists(address):
            return self.reply(409, {"error": "exists"})
        added = setup("email", "add", address, password)
        if added.returncode != 0:
            if "already exists" in (added.stdout + added.stderr):
                return self.reply(409, {"error": "exists"})
            return self.reply(500, {"error": "could not add mailbox"})
        setup("quota", "set", address, QUOTA)
        return self.reply(201, {"address": address})

    def log_message(self, fmt: str, *args) -> None:
        print(f"{self.client_address[0]} {fmt % args}", flush=True)


if __name__ == "__main__":
    bind = os.environ.get("PROVISION_BIND", "192.168.2.105")
    port = int(os.environ.get("PROVISION_PORT", "8471"))
    ThreadingHTTPServer((bind, port), Handler).serve_forever()
