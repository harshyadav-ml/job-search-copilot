/**
 * services/tailoring/lib/env.ts
 *
 * Validated Environment Variables Schema using Zod.
 * Validates Groq API keys, model configuration, and service tokens.
 */

import { z } from "zod";

const INSECURE_PLACEHOLDER_TOKENS = new Set([
  "dev_service_token",
  "dev_service_token_change_in_production",
  "copilot_secret_token_2026",
]);

const tailoringEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1).default("file:./dev.db"),
  DB_CA_CERT: z.string().optional(),
  PGSSLROOTCERT: z.string().optional(),
  SERVICE_TOKEN: z.string().min(8).optional(),
  GROQ_API_KEY: z.string().optional(),
  GROQ_MODEL: z.string().default("openai/gpt-oss-120b"),
  LLM_TIMEOUT: z.coerce.number().positive().default(30),
  LLM_MAX_CONCURRENCY: z.coerce.number().positive().default(2),
  FILE_STORAGE_PATH: z.string().default("./public/exports"),
  CORS_ALLOWED_ORIGINS: z.string().default("http://localhost:3000"),
  PORT: z.coerce.number().default(8002),
});

export type TailoringEnv = z.infer<typeof tailoringEnvSchema>;

function parseTailoringEnv(): TailoringEnv {
  const isProd = process.env.NODE_ENV === "production";
  const result = tailoringEnvSchema.safeParse(process.env);
  if (!result.success) {
    console.error("❌ Invalid environment variables for Tailoring Service:", result.error.format());
    if (isProd) {
      throw new Error("Invalid environment configuration for Tailoring Service.");
    }
    return tailoringEnvSchema.parse({
      ...process.env,
      DATABASE_URL: process.env.DATABASE_URL || "file:./dev.db",
      SERVICE_TOKEN: process.env.SERVICE_TOKEN || "dev_service_token",
    });
  }

  const token = result.data.SERVICE_TOKEN?.trim() || "";
  if (isProd && (!token || INSECURE_PLACEHOLDER_TOKENS.has(token))) {
    throw new Error("SERVICE_TOKEN must be set to a secure non-default value in production.");
  }

  return {
    ...result.data,
    SERVICE_TOKEN: token || (isProd ? undefined : "dev_service_token"),
  };
}

export const env = parseTailoringEnv();
