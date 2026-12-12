# ==============================================================================
# Tailoring Service — Multi-arch Production Dockerfile (multi-stage)
# Build context: repo root (so packages/contracts and workspace root are accessible)
# Usage:
#   API:    docker run <image>                                    (default CMD)
#   Worker: docker run <image> npm run worker --workspace services/tailoring
#
# ARM64 (Apple Silicon) compatibility:
#   better-sqlite3 and @prisma/adapter-better-sqlite3 are native C++ addons.
#   They compile from source via node-gyp, which requires python3 + make + g++.
#   node:20-slim omits these; we install them in the build stage only and strip
#   them before copying the final runtime image, keeping the runtime slim.
#
# Notes:
#   - `npx prisma generate` runs at BUILD time only — never at deploy/runtime.
#     The schema source of truth is db/migrations/ (EC-H8.12).
#   - Fonts for PDF generation (@react-pdf/renderer) are bundled in the image.
#   - Generated PDFs are written to FILE_STORAGE_PATH (/var/lib/tailoring/files).
#     Mount a named Docker volume there in production.
# ==============================================================================

# ── Stage 1: build ─────────────────────────────────────────────────────────────
FROM node:20-slim AS build

WORKDIR /repo

# Disable Next.js telemetry and suppress any build-time network calls.
# NEXT_TELEMETRY_DISABLED prevents the telemetry ping.
# The font network calls are disabled via optimizeFonts: false in next.config.mjs.
ENV NEXT_TELEMETRY_DISABLED=1

# Install node-gyp build toolchain (python3, make, g++).
# These are needed to compile better-sqlite3 / @prisma/adapter-better-sqlite3
# from source on ARM64 (no pre-built linux-arm64 binaries ship in the tarball).
# They are installed BEFORE npm ci so the native addon compiles successfully.
# This layer is in the build stage ONLY — it is never copied to the runtime stage.
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

# Copy workspace manifests first for better layer caching
COPY package.json package-lock.json ./
COPY packages/ ./packages/
COPY services/tailoring/ ./services/tailoring/

# Install all workspace deps (including devDeps needed for prisma generate + build).
# node-gyp compiles better-sqlite3 here using the build tools installed above.
RUN npm ci --workspace=services/tailoring --workspace=@copilot/contracts --workspace=@copilot/pdf --include-workspace-root

# Compile workspace packages (contracts + pdf)
RUN npx tsc -p packages/contracts/zod/tsconfig.json && npx tsc -p packages/pdf/tsconfig.json

# Generate Prisma client (client-only; never prisma migrate — EC-H8.12)
RUN npx prisma generate --schema=services/tailoring/prisma/schema.prisma

# Build the Next.js / Fastify app, then strip build-only caches/binaries/CLIs and
# split runtime node_modules into small buckets so Docker Hub uploads stay fast.
RUN npm run build --workspace=services/tailoring \
 && rm -rf \
      /repo/services/tailoring/.next/cache \
      /repo/node_modules/@next/swc-* \
      /repo/node_modules/prisma \
      /repo/node_modules/@prisma/studio-core \
      /repo/node_modules/@prisma/engines \
      /repo/node_modules/@prisma/dev \
      /repo/node_modules/@prisma/fetch-engine \
      /repo/node_modules/effect \
      /repo/node_modules/@electric-sql \
      /repo/node_modules/typescript \
      /repo/node_modules/@typescript-eslint \
      /repo/node_modules/eslint* \
      /repo/node_modules/@eslint* \
      /repo/node_modules/@types \
      /repo/node_modules/tailwindcss \
 && mkdir -p /stage/nm_scoped /stage/nm_al /stage/nm_mz \
 && sh -c 'mv /repo/node_modules/@* /repo/node_modules/.[!.]* /stage/nm_scoped/ 2>/dev/null || true' \
 && sh -c 'mv /repo/node_modules/[a-lA-L]* /stage/nm_al/ 2>/dev/null || true' \
 && sh -c 'mv /repo/node_modules/* /stage/nm_mz/ 2>/dev/null || true'

# ── Stage 2: production runtime ────────────────────────────────────────────────
# Start fresh from node:20-slim. The build tools (python3, make, g++) are NOT
# copied here — only the compiled output from the build stage is included.
# This keeps the runtime image slim and free of compilation toolchains.
FROM node:20-slim AS runtime

WORKDIR /repo

# Create non-root user and PDF output directory BEFORE COPY --chown so we never
# duplicate the entire /repo tree in a second chown -R layer.
RUN useradd -m -u 1001 app \
 && mkdir -p /var/lib/tailoring/files /repo/node_modules \
 && chown -R app:app /var/lib/tailoring /repo

# Copy the built workspace in small, fast layers owned by uid/gid 1001 (app)
COPY --from=build --chown=1001:1001 /repo/package.json /repo/package-lock.json ./
COPY --from=build --chown=1001:1001 /repo/packages ./packages
COPY --from=build --chown=1001:1001 /stage/nm_scoped ./node_modules
COPY --from=build --chown=1001:1001 /stage/nm_al ./node_modules
COPY --from=build --chown=1001:1001 /stage/nm_mz ./node_modules
COPY --from=build --chown=1001:1001 /repo/services ./services

ENV PORT=8002
ENV FILE_STORAGE_PATH=/var/lib/tailoring/files

USER app

# ── Health check ───────────────────────────────────────────────────────────────
HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 \
  CMD node -e \
    "require('http').get('http://localhost:8002/healthz',r=>{process.exit(r.statusCode===200?0:1)})" \
    || exit 1

# ── Default: API process ───────────────────────────────────────────────────────
# Override CMD in docker-compose for the worker process:
#   command: ["npm", "run", "worker", "--workspace", "services/tailoring"]
EXPOSE 8002
CMD ["npm", "start", "--workspace", "services/tailoring"]
