# syntax=docker/dockerfile:1
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Tahti ry <https://tahti.live>
#
# Reference mastering with Matchering (sergree/matchering, pinned in
# requirements.txt). CPU only: numpy/scipy DSP, a few seconds per track.
#
# Build from repo root:
#   docker build -f services/mastering/Dockerfile -t tahti/mastering .

FROM python:3.11-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg libsndfile1 git \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY services/mastering/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY services/mastering/main.py ./

EXPOSE 8091
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8091/health')"
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8091"]
