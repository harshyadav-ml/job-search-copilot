# ==============================================================================
# apps/web/Dockerfile — Web + Gateway (Next.js)
# Build context: repo root
# Local use only — production runs on Vercel.
#
# ARM64 (Apple Silicon) compatibility:
#   better-sqlite3 is a native C++ addon used for local/test SQLite access.
#   It compiles from source via node-gyp, which requires python3 + make + g++.
#   node:20-slim omits these; we install them in the build stage only and they
#   are NOT present in the runtime stage, keeping the final image slim.
# ==============================================================================

# ── Stage 1: build ─────────────────────────────────────────────────────────────
FROM node:20-slim AS build

WORKDIR /repo

# Disable Next.js telemetry and suppress build-time network calls.
ENV NEXT_TELEMETRY_DISABLED=1

# Install node-gyp build toolchain — required to compile better-sqlite3 on ARM64.
# Build stage only; never copied to the runtime stage.
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

# Copy workspace manifests
COPY package.json package-lock.json ./
COPY packages/ ./packages/
COPY db/ ./db/
COPY apps/web/ ./apps/web/

# Install workspace deps (node-gyp compiles better-sqlite3 here)
RUN npm ci --workspace=apps/web --workspace=@copilot/contracts --workspace=@copilot/pdf --include-workspace-root

# Compile workspace packages (contracts + pdf)
RUN npx tsc -p packages/contracts/zod/tsconfig.json && npx tsc -p packages/pdf/tsconfig.json

# Build Next.js
RUN npm run build --workspace=apps/web

# ── Stage 2: runtime ──────────────────────────────────────────────────────────
# Fresh node:20-slim — build tools are NOT copied here.
# The compiled better-sqlite3 .node binary inside node_modules is copied as-is.
FROM node:20-slim AS runtime

WORKDIR /repo

COPY --from=build /repo ./

RUN useradd -m -u 1001 app \
 && chown -R app:app /repo

USER app

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 \
  CMD node -e \
    "require('http').get('http://localhost:3000/api/health',r=>{process.exit(r.statusCode===200?0:1)})" \
    || exit 1

CMD ["npm", "start", "--workspace", "apps/web"]
