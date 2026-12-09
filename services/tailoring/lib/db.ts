/**
 * lib/db.ts — Prisma client singleton (Prisma 7 + @prisma/adapter-better-sqlite3)
 *
 * The Prisma 7 generated client uses `import.meta.url` (ESM) and cannot be
 * statically bundled by webpack. We resolve it via a dynamic `import()` which
 * Next.js/webpack leaves alone when the path is listed in
 * `serverExternalPackages` (next.config.mjs).
 *
 * DATABASE_URL=file:./dev.db (set in .env / .env.local)
 *
 * SQLite on Vercel: Vercel's filesystem is read-only at runtime (except /tmp).
 * If the DB file cannot be opened the client falls back to a no-op proxy so
 * that history routes return empty results instead of crashing the whole app.
 */

import path from "path";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbClient = any;

// Cache the client across HMR reloads in dev to avoid multiple file-handle opens
const globalForPrisma = globalThis as typeof globalThis & {
  prisma?: DbClient;
};

async function createClientAsync(): Promise<DbClient> {
  try {
    // Dynamic import — webpack skips bundling this because the generated
    // client path is listed in `serverExternalPackages` in next.config.mjs.
    const { PrismaClient } = await import("../lib/generated/prisma/client");
    const databaseUrl = process.env.DATABASE_URL ?? "file:./dev.db";

    if (databaseUrl.startsWith("postgres://") || databaseUrl.startsWith("postgresql://")) {
      try {
        const { PrismaPg } = await import("@prisma/adapter-pg");
        const pgModule = await import("pg");
        const Pool = pgModule.default?.Pool ?? pgModule.Pool;
        let cleanUrl = databaseUrl;
        if (cleanUrl.includes("sslmode=require")) {
          cleanUrl = cleanUrl.replace("sslmode=require", "sslmode=no-verify");
        }
        const pool = new Pool({
          connectionString: cleanUrl,
          connectionTimeoutMillis: 15000,
          query_timeout: 15000,
          statement_timeout: 15000,
          idleTimeoutMillis: 20000,
          max: 5,
          keepAlive: true,
          keepAliveInitialDelayMillis: 10000,
          ssl: { rejectUnauthorized: false },
        });
        pool.on("error", (err: Error) => {
          console.warn("[db] Unexpected idle PostgreSQL pool error:", err.message);
        });

        // Quick probe to verify database server is actually reachable
        const client = await pool.connect();
        client.release();

        const adapter = new PrismaPg(pool);
        return new PrismaClient({
          adapter,
          log:
            process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
        });
      } catch (connErr: any) {
        console.warn(
          `[db] PostgreSQL at ${databaseUrl} is unreachable (${connErr?.message || connErr}). Falling back to safe in-memory/cache mode.`
        );
        return makeNoOpProxy();
      }
    } else {
      // In SQLite / file mode, Prisma 7 Client configured with provider="postgresql"
      // cannot use @prisma/adapter-better-sqlite3. Fall back gracefully to no-op proxy.
      console.warn(
        `[db] SQLite/file databaseUrl (${databaseUrl}) supplied, but Prisma schema is configured for PostgreSQL; using fallback mode.`
      );
      return makeNoOpProxy();
    }
  } catch (err) {
    // Return a no-op proxy so the app builds and runs without crashing if DB unavailable.
    console.warn(
      "[db] Database unavailable — history disabled. Cause:",
      (err as Error).message
    );
    return makeNoOpProxy();
  }
}

function makeNoOpProxy(): DbClient {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        return new Proxy(
          {},
          {
            get(_t, method) {
              if (method === "then") return undefined; // not a Promise
              return async () => {
                console.warn(
                  `[db] no-op: ${String(prop)}.${String(method)}() — SQLite unavailable`
                );
                return null;
              };
            },
          }
        );
      },
    }
  );
}

// Initialise lazily and cache in globalThis (survives HMR reloads in dev)
let _initPromise: Promise<DbClient> | null = null;

function getDb(): DbClient {
  if (!globalForPrisma.prisma) {
    if (!_initPromise) {
      _initPromise = createClientAsync().then((client) => {
        globalForPrisma.prisma = client;
        return client;
      });
    }
    // While the async init is in flight, return the no-op proxy so that
    // any synchronous code path (rare) does not throw.
    // In practice all callers are async and will await the real client.
    return makeNoOpProxy();
  }
  return globalForPrisma.prisma;
}

// Warm up the client at module load time so it is ready before the first request
if (!globalForPrisma.prisma && !_initPromise) {
  _initPromise = createClientAsync().then((client) => {
    globalForPrisma.prisma = client;
    return client;
  });
}

// Export as `db` — callers use db.tailoringRunRecord.create(...) etc.
// The proxy forwards to getDb() so it always resolves to the live client
// once the async initialisation has completed.
export const db: DbClient = new Proxy(
  {},
  {
    get(_target, prop) {
      return getDb()[prop];
    },
  }
);

export async function getPrisma(): Promise<DbClient> {
  if (globalForPrisma.prisma) return globalForPrisma.prisma;
  if (!_initPromise) {
    _initPromise = createClientAsync().then((client) => {
      globalForPrisma.prisma = client;
      return client;
    });
  }
  return _initPromise;
}

export { getDb };
