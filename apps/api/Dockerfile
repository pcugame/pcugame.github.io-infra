# Build context: repo root (npm workspaces).
# Built via .github/workflows/deploy-api.yml with context=. file=apps/api/Dockerfile

# Pinned local-only metadata parser. Directory publish avoids native extraction on noexec /tmp.
FROM --platform=$BUILDPLATFORM mcr.microsoft.com/dotnet/sdk:10.0.401-noble@sha256:e70cdb7f80b0348f5cb85f19a8f670fca061f033d57eed12fa003d58b0e06317 AS ue-inspector
WORKDIR /src
ARG TARGETARCH
COPY tools/ue-inspector/.vendor ./.vendor
COPY tools/ue-inspector/UeInspector.csproj tools/ue-inspector/Program.cs tools/ue-inspector/packages.lock.json ./
RUN case "$TARGETARCH" in amd64) ue_rid=linux-x64 ;; arm64) ue_rid=linux-arm64 ;; *) exit 1 ;; esac && \
    dotnet restore UeInspector.csproj --locked-mode -p:RestorePackagesWithLockFile=true -p:CUE4PARSE_SKIP_NATIVE=true && \
    dotnet publish UeInspector.csproj --no-restore -c Release -r "$ue_rid" --self-contained true -p:CUE4PARSE_SKIP_NATIVE=true -o /out && \
    cp .vendor/LICENSE /out/CUE4Parse.LICENSE && cp .vendor/NOTICE /out/CUE4Parse.NOTICE

# ── Stage 1: Install dependencies ──
FROM node:26.12.1-bookworm-slim AS deps
WORKDIR /app
# openssl CLI is required at install time so @prisma/engines' postinstall
# detects OpenSSL 3.0.x and downloads the matching engines. Without it,
# detection silently falls back to debian-openssl-1.1.x and the runtime
# fails on bookworm with "Can't write to @prisma/engines" at migrate time.
RUN apt-get update && \
    apt-get install -y --no-install-recommends openssl && \
    rm -rf /var/lib/apt/lists/*
# Copy every workspace manifest so `npm ci` at the root installs all of
# them in one shot. Using `--workspace=apps/api` is tempting for image
# size, but npm (v10) silently skips platform-specific optional deps
# (@img/sharp-linux-x64, @napi-rs/canvas-linux-x64-gnu, ...) when a
# workspace filter is active — sharp then fails to load at runtime with
# "Could not load the sharp module using the linux-x64 runtime".
COPY package.json package-lock.json ./
COPY packages/contracts/package.json ./packages/contracts/
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
RUN npm ci
# npm workspace installs can place sharp and its platform-specific optional
# packages at different node_modules levels. Install the Linux runtime pair
# directly so they land in /app/node_modules/@img/, where the hoisted sharp
# module will find the matching binary and libvips at runtime.
RUN npm install --no-save \
      @img/sharp-linux-x64@0.35.5 \
      @img/sharp-libvips-linux-x64@1.3.4

# ── Stage 2: Build TypeScript ──
FROM node:26.12.1-bookworm-slim AS builder
WORKDIR /app
RUN apt-get update && \
    apt-get install -y --no-install-recommends openssl && \
    rm -rf /var/lib/apt/lists/*
COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY packages/contracts ./packages/contracts
COPY apps/api ./apps/api
# Workspace-scoped bins (prisma, tsc) live here, not hoisted to root node_modules
COPY --from=deps /app/apps/api/node_modules ./apps/api/node_modules
RUN npm run build --workspace=@pcu/contracts && \
    npm run db:generate --workspace=apps/api && \
    npm run build --workspace=apps/api

# Phase 2 includes the existing contract migration. Only the fenced cutover
# command may apply it; starting the runtime never migrates the database.

# ── Stage 3: Production image ──
FROM node:26.12.1-bookworm-slim AS runner
ARG RELEASE_SOURCE_SHA
LABEL org.opencontainers.image.revision="${RELEASE_SOURCE_SHA}"
LABEL org.opencontainers.image.source="https://github.com/pcugame/pcugame.github.io-infra"
WORKDIR /app
ENV NODE_ENV=production

RUN apt-get update && \
    apt-get install -y --no-install-recommends ffmpeg poppler-utils wget openssl && \
    rm -rf /var/lib/apt/lists/* && \
    groupadd --system --gid 1001 appgroup && \
    useradd --system --uid 1001 --gid appgroup --no-create-home --shell /usr/sbin/nologin appuser

COPY --from=ue-inspector /out /opt/ue-inspector
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=builder /app/packages/contracts/package.json ./packages/contracts/
COPY --from=builder /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/apps/api/dist-release ./apps/api/dist-release
COPY --from=builder /app/apps/api/prisma/schema.prisma ./apps/api/prisma/
COPY --from=builder /app/apps/api/prisma/migrations ./apps/api/prisma/migrations
COPY --from=builder /app/apps/api/prisma/contract-migration-paths ./apps/api/prisma/contract-migration-paths
COPY --from=builder /app/apps/api/prisma.config.ts ./apps/api/prisma.config.ts
COPY --from=builder /app/apps/api/package.json ./apps/api/
COPY --from=builder /app/package.json ./
COPY LICENSE ./

RUN mkdir -p /app/storage/protected /app/storage/public && \
    chown -R appuser:appgroup /app/storage

USER appuser

WORKDIR /app/apps/api

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:4000/api/health || exit 1

# Schema transition is an explicit, fenced release operation. Runtime
# startup never applies pending migrations as a side effect.
CMD ["node", "dist/server.js"]
