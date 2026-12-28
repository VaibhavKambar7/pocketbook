# syntax=docker/dockerfile:1.7
#
# Pocketbook production image.
#   - web:    node_modules/.bin/next start  (Next.js server, loopback-published by compose)
#   - worker: node_modules/.bin/tsx worker/index.ts  (background enrichment worker)
# Both processes run from this single image and share the mounted /data volume.
#
# Node is pinned to 22.24 LTS (Debian bookworm slim) by tag and multi-arch digest.
ARG NODE_IMAGE=node:22.24-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e

FROM ${NODE_IMAGE} AS base
ENV NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production \
    npm_config_update_notifier=false \
    npm_config_fund=false \
    npm_config_audit=false
WORKDIR /app

# ---------------------------------------------------------------------------
# Dependencies: full install (dev dependencies include tsx for the TS worker
# and the Tailwind/TypeScript toolchain used by `next build`).
# python3/make/g++ let better-sqlite3 build from source if no prebuilt binary
# matches the pinned Node ABI.
# ---------------------------------------------------------------------------
FROM base AS deps
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --include=dev

# ---------------------------------------------------------------------------
# Build: Next.js production build.
# ---------------------------------------------------------------------------
FROM base AS builder
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Ensure public/ exists even if the app has no static assets yet.
RUN mkdir -p public && npm run build

# ---------------------------------------------------------------------------
# Runtime: non-root `node`, read-only root filesystem compatible (compose
# mounts tmpfs for /tmp and /app/.next/cache), sqlite3 CLI for online backups.
# ---------------------------------------------------------------------------
FROM base AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends sqlite3 ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/.next ./.next
COPY --from=builder --chown=node:node /app/public ./public
COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/package-lock.json ./package-lock.json
COPY --from=builder --chown=node:node /app/next.config.ts ./next.config.ts
COPY --from=builder --chown=node:node /app/tsconfig.json ./tsconfig.json
COPY --from=builder --chown=node:node /app/src ./src
COPY --from=builder --chown=node:node /app/worker ./worker
COPY --from=builder --chown=node:node /app/scripts ./scripts

USER node
EXPOSE 3000
CMD ["node_modules/.bin/next", "start", "-H", "0.0.0.0", "-p", "3000"]
