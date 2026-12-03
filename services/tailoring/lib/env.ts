/**
 * services/tailoring/lib/env.ts
 *
 * Validated Environment Variables Schema using Zod.
 * Validates Groq API keys, model configuration, and service tokens.
 */

import { z } from "zod";

const tailoringEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1).default("file:./dev.db"),
  SERVICE_TOKEN: z.string().min(8).default("dev_service_token"),
  GROQ_API_KEY: z.string().optional(),
  GROQ_MODEL: z.string().default("llama-3.3-70b-versatile"),
  LLM_TIMEOUT: z.coerce.number().positive().default(30),
  LLM_MAX_CONCURRENCY: z.coerce.number().positive().default(2),
  FILE_STORAGE_PATH: z.string().default("./public/exports"),
  CORS_ALLOWED_ORIGINS: z.string().default("http://localhost:3000"),
  PORT: z.coerce.number().default(8002),
});

export type TailoringEnv = z.infer<typeof tailoringEnvSchema>;

function parseTailoringEnv(): TailoringEnv {
  const result = tailoringEnvSchema.safeParse(process.env);
  if (!result.success) {
    console.error("❌ Invalid environment variables for Tailoring Service:", result.error.format());
    return tailoringEnvSchema.parse({
      ...process.env,
      DATABASE_URL: process.env.DATABASE_URL || "file:./dev.db",
      SERVICE_TOKEN: process.env.SERVICE_TOKEN || "dev_service_token",
    });
  }
  return result.data;
}

export const env = parseTailoringEnv();
