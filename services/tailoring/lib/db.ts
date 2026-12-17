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

import fs from "fs";
import path from "path";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbClient = any;

const PG_RETRY_COOLDOWN_MS = 30_000;

// Cache the client across HMR reloads in dev to avoid multiple file-handle opens
const globalForPrisma = globalThis as typeof globalThis & {
  prisma?: DbClient;
  __tailoringPgRetryAfter?: number;
};

function findMonorepoRoot(startDir: string): string {
  let current = path.resolve(startDir);
  for (let i = 0; i < 5; i++) {
    if (
      fs.existsSync(path.join(current, "db", "schema_sqlite.sql")) ||
      fs.existsSync(path.join(current, "db", "migrations"))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(startDir);
}

const _warnedCertPaths = new Set<string>();

function readCertFileSafe(filePath: string): string | undefined {
  try {
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, "utf8");
    }
  } catch (err) {
    if (!_warnedCertPaths.has(filePath)) {
      _warnedCertPaths.add(filePath);
      console.warn(`[db] Unable to read CA cert at "${filePath}": ${(err as Error).message}`);
    }
  }
  return undefined;
}

function resolvePgCaCert(): string | undefined {
  const caCert = process.env.DB_CA_CERT?.trim().replace(/^["']|["']$/g, "").trim();
  if (caCert) {
    if (caCert.includes("-----BEGIN")) {
      return caCert.replace(/\\n/g, "\n");
    }
    const directCa = readCertFileSafe(caCert);
    if (directCa) return directCa;
    const repoRelative = path.resolve(findMonorepoRoot(process.cwd()), caCert);
    const relativeCa = readCertFileSafe(repoRelative);
    if (relativeCa) return relativeCa;
  }
  const rootCertPath = process.env.PGSSLROOTCERT?.trim().replace(/^["']|["']$/g, "").trim();
  if (rootCertPath) {
    const directRoot = readCertFileSafe(rootCertPath);
    if (directRoot) return directRoot;
    const repoRelativeRoot = path.resolve(findMonorepoRoot(process.cwd()), rootCertPath);
    const relativeRoot = readCertFileSafe(repoRelativeRoot);
    if (relativeRoot) return relativeRoot;
  }
  return undefined;
}

/**
 * Strips `sslmode` from a Postgres connectionString when an explicit `ssl`
 * object is supplied so pg-connection-string cannot overwrite `ca`/`rejectUnauthorized`.
 */
export function preparePgConnectionString(databaseUrl: string, stripSslMode = true): string {
  if (!stripSslMode || !databaseUrl) return databaseUrl;
  try {
    const parsed = new URL(databaseUrl);
    let modified = false;
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (key.toLowerCase() === "sslmode") {
        parsed.searchParams.delete(key);
        modified = true;
      }
    }
    return modified ? parsed.toString() : databaseUrl;
  } catch {
    return databaseUrl.replace(/([?&])sslmode=[^&]*&?/gi, "$1").replace(/[?&]$/, "");
  }
}

export function resolvePgSslConfig(
  databaseUrl: string
): { rejectUnauthorized: boolean; ca?: string } | undefined {
  const ca = resolvePgCaCert();
  if (ca) {
    return { rejectUnauthorized: true, ca };
  }
  if (/sslmode=disable/i.test(databaseUrl)) {
    return undefined;
  }
  const isLocalHost = /@(localhost|127\.0\.0\.1|postgres)(:|\/|$)/i.test(databaseUrl);
  const requestsSsl = /sslmode=(require|verify-ca|verify-full|prefer)/i.test(databaseUrl);
  if (isLocalHost && !requestsSsl) {
    return undefined;
  }
  return { rejectUnauthorized: true };
}

async function createClientAsync(): Promise<{ client: DbClient; cacheable: boolean }> {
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
        const ssl = resolvePgSslConfig(databaseUrl);
        const connectionString = preparePgConnectionString(databaseUrl, Boolean(ssl));
        const pool = new Pool({
          connectionString,
          ...(ssl ? { ssl } : {}),
          connectionTimeoutMillis: 15000,
          query_timeout: 15000,
          statement_timeout: 15000,
          idleTimeoutMillis: 20000,
          max: 5,
          keepAlive: true,
          keepAliveInitialDelayMillis: 10000,
        });
        pool.on("error", (err: Error) => {
          console.warn("[db] Unexpected idle PostgreSQL pool error:", err.message);
        });

        // Quick probe to verify database server is actually reachable
        const client = await pool.connect();
        client.release();

        const adapter = new PrismaPg(pool);
        return {
          client: new PrismaClient({
            adapter,
            log:
              process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
          }),
          cacheable: true,
        };
      } catch (connErr: unknown) {
        const errMsg = connErr instanceof Error ? connErr.message : String(connErr);
        console.warn(
          `[db] PostgreSQL at ${databaseUrl} is unreachable (${errMsg}). Falling back to safe in-memory/cache mode.`
        );
        globalForPrisma.__tailoringPgRetryAfter = Date.now() + PG_RETRY_COOLDOWN_MS;
        return { client: makeNoOpProxy(), cacheable: false };
      }
    } else {
      // In SQLite / file mode, Prisma 7 Client configured with provider="postgresql"
      // cannot use @prisma/adapter-better-sqlite3. Fall back gracefully to no-op proxy.
      console.warn(
        `[db] SQLite/file databaseUrl (${databaseUrl}) supplied, but Prisma schema is configured for PostgreSQL; using fallback mode.`
      );
      return { client: makeNoOpProxy(), cacheable: true };
    }
  } catch (err) {
    // Return a no-op proxy so the app builds and runs without crashing if DB unavailable.
    console.warn(
      "[db] Database unavailable — history disabled. Cause:",
      (err as Error).message
    );
    return { client: makeNoOpProxy(), cacheable: true };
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
                  `[db] no-op: ${String(prop)}.${String(method)}() — DB unavailable`
                );
                if (method === "findMany" || method === "groupBy") return [];
                if (method === "count") return 0;
                return null;
              };
            },
          }
        );
      },
    }
  );
}

// Initialise lazily and cache only real/non-transient clients in globalThis
let _initPromise: Promise<DbClient> | null = null;

function shouldRetryPgConnect(): boolean {
  return Date.now() >= (globalForPrisma.__tailoringPgRetryAfter || 0);
}

function startClientInit(): Promise<DbClient> {
  _initPromise = createClientAsync().then(({ client, cacheable }) => {
    if (cacheable) {
      globalForPrisma.prisma = client;
    } else {
      _initPromise = null;
    }
    return client;
  });
  return _initPromise;
}

function getDb(): DbClient {
  if (!globalForPrisma.prisma) {
    if (!_initPromise && shouldRetryPgConnect()) {
      startClientInit();
    }
    // While the async init is in flight (or during PG retry cooldown), return the no-op proxy.
    return makeNoOpProxy();
  }
  return globalForPrisma.prisma;
}

// Warm up the client at module load time so it is ready before the first request
if (!globalForPrisma.prisma && !_initPromise && shouldRetryPgConnect()) {
  startClientInit();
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
  if (_initPromise) return _initPromise;
  if (!shouldRetryPgConnect()) return makeNoOpProxy();
  return startClientInit();
}

export { getDb };
