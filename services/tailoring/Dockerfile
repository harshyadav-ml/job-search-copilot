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
RUN npm ci --workspace=services/tailoring --workspace=@copilot/contracts --include-workspace-root

# Compile contracts TypeScript schemas to dist/ so dist/src/index.js is guaranteed present
RUN npx tsc -p packages/contracts/zod/tsconfig.json

# Generate Prisma client (client-only; never prisma migrate — EC-H8.12)
RUN npx prisma generate --schema=services/tailoring/prisma/schema.prisma

# Build the Next.js / Fastify app
RUN npm run build --workspace=services/tailoring

# ── Stage 2: production runtime ────────────────────────────────────────────────
# Start fresh from node:20-slim. The build tools (python3, make, g++) are NOT
# copied here — only the compiled output from the build stage is included.
# This keeps the runtime image slim and free of compilation toolchains.
FROM node:20-slim AS runtime

WORKDIR /repo

# Copy the full built workspace from the build stage.
# The compiled better-sqlite3 .node binary is already inside node_modules;
# no source compilation is needed at runtime.
COPY --from=build /repo ./

# Create non-root user and PDF output directory
RUN useradd -m -u 1001 app \
 && mkdir -p /var/lib/tailoring/files \
 && chown -R app:app /var/lib/tailoring /repo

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
