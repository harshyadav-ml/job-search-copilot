/**
 * apps/web/lib/env.ts
 *
 * Validated Environment Variables Schema using Zod.
 * Ensures all required environment variables are present and correctly typed at runtime.
 */

import { z } from "zod";

const INSECURE_SERVICE_TOKENS = new Set([
  "dev_service_token",
  "dev_service_token_change_in_production",
  "copilot_secret_token_2026",
]);

const INSECURE_APPROVAL_SECRETS = new Set([
  "dev_approval_token_secret",
]);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  NEXT_PUBLIC_GATEWAY_URL: z.string().url().default("http://localhost:3000"),
  DATABASE_URL: z.string().min(1).default("file:./db/dev.db"),
  SQLITE_DB_PATH: z.string().optional(),
  DB_CA_CERT: z.string().optional(),
  PGSSLROOTCERT: z.string().optional(),
  APP_ACCESS_KEY: z.string().min(8).optional(),
  SERVICE_TOKEN: z.string().min(8).optional(),
  APPROVAL_TOKEN_SECRET: z.string().min(8).optional(),
  DISCOVERY_URL: z.string().url().optional(),
  DISCOVERY_SERVICE_URL: z.string().url().optional(),
  TAILORING_URL: z.string().url().optional(),
  TAILORING_SERVICE_URL: z.string().url().optional(),
  OUTREACH_URL: z.string().url().optional(),
  OUTREACH_SERVICE_URL: z.string().url().optional(),
  MASTER_MATCH_THRESHOLD: z.coerce.number().min(0).max(100).default(65),
  MASTER_MAX_AUTO_TAILOR: z.coerce.number().min(1).max(50).default(5),
  MASTER_TAILOR_CONCURRENCY: z.coerce.number().min(1).max(10).default(2),
});

export type Env = z.infer<typeof envSchema>;

function parseEnv(): Env {
  const isProd = process.env.NODE_ENV === "production";
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    console.error("❌ Invalid environment variables:", result.error.format());
    // In development or test, fall back gracefully with defaults
    if (!isProd) {
      return envSchema.parse({
        ...process.env,
        DATABASE_URL: process.env.DATABASE_URL || "file:./db/dev.db",
        SERVICE_TOKEN: process.env.SERVICE_TOKEN || "dev_service_token",
        APPROVAL_TOKEN_SECRET: process.env.APPROVAL_TOKEN_SECRET || "dev_approval_token_secret",
      });
    }
    throw new Error("Invalid environment configuration.");
  }

  const serviceToken = result.data.SERVICE_TOKEN?.trim() || "";
  const approvalSecret = result.data.APPROVAL_TOKEN_SECRET?.trim() || "";
  const appAccessKey = result.data.APP_ACCESS_KEY?.trim() || "";

  if (isProd) {
    if (!serviceToken || INSECURE_SERVICE_TOKENS.has(serviceToken)) {
      throw new Error("SERVICE_TOKEN must be set to a secure non-default value in production.");
    }
    if (!approvalSecret || INSECURE_APPROVAL_SECRETS.has(approvalSecret)) {
      throw new Error("APPROVAL_TOKEN_SECRET must be set to a secure non-default value in production.");
    }
    if (!appAccessKey) {
      throw new Error("APP_ACCESS_KEY must be set in production.");
    }
  }

  return {
    ...result.data,
    SERVICE_TOKEN: serviceToken || (isProd ? undefined : "dev_service_token"),
    APPROVAL_TOKEN_SECRET: approvalSecret || (isProd ? undefined : "dev_approval_token_secret"),
    APP_ACCESS_KEY: appAccessKey || undefined,
  };
}

export const env = parseEnv();
