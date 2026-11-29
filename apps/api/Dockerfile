# syntax=docker/dockerfile:1
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Tahti ry <https://tahti.live>
#
# Build from repo root:
#   docker build -f apps/api/Dockerfile -t tahti/api .

FROM node:24-alpine
RUN apk add --no-cache python3 make g++ openssl openssl-dev && \
    corepack enable && corepack prepare pnpm@9 --activate && \
    npm install -g tsx@4

WORKDIR /app

# Workspace manifests first for layer caching (pnpm needs all of them)
COPY .npmrc pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY packages/db/package.json       ./packages/db/
COPY packages/ledger/package.json   ./packages/ledger/
COPY packages/images/package.json   ./packages/images/
COPY packages/mixcloud/package.json ./packages/mixcloud/
COPY packages/hearthis/package.json ./packages/hearthis/
COPY packages/revelator/package.json ./packages/revelator/
COPY packages/shared/package.json   ./packages/shared/
COPY packages/audio-edit/package.json ./packages/audio-edit/
COPY apps/api/package.json             ./apps/api/
COPY apps/worker/package.json          ./apps/worker/
COPY services/orchestrator/package.json ./services/orchestrator/
COPY scripts/check-node-version.mjs ./scripts/

RUN pnpm install --frozen-lockfile

# Source (after install for better layer caching)
COPY packages/db/src     ./packages/db/src
COPY packages/db/prisma  ./packages/db/prisma
COPY packages/ledger/src  ./packages/ledger/src
COPY packages/images/src  ./packages/images/src
COPY packages/mixcloud/src ./packages/mixcloud/src
COPY packages/hearthis/src ./packages/hearthis/src
COPY packages/revelator/src ./packages/revelator/src
COPY packages/shared/src  ./packages/shared/src
COPY packages/audio-edit/src ./packages/audio-edit/src
COPY apps/api/src        ./apps/api/src
COPY apps/api/scripts    ./apps/api/scripts

# Generate Prisma client into node_modules/.prisma
RUN pnpm --filter @tahti/db db:generate

ARG RELEASE_VERSION=dev
ENV NODE_ENV=production PORT=3001 RELEASE_VERSION=${RELEASE_VERSION}
EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO /dev/null http://127.0.0.1:3001/health || exit 1

CMD ["tsx", "apps/api/src/index.ts"]
