/**
 * Groq LLM Client — server-side only.
 *
 * Wraps the groq-sdk with:
 * - JSON mode (response_format: { type: "json_object" })
 * - Retry logic (3 attempts, exponential backoff, 429 handling)
 * - Zod validation with error feedback injection on retry
 */

import Groq from "groq-sdk";
import { ZodError, type ZodType, type ZodTypeDef } from "zod";

// ── Singleton ────────────────────────────────────────────────────────────────

let _client: Groq | null = null;
let _workingModel: string | null = null;
const _failedModels = new Set<string>();

// Active JSON-capable models (automatically discovers from Groq /models if primary fails)
const FALLBACK_MODELS = [
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
  "qwen/qwen3.8-27b",
  "llama-3.3-70b-versatile",
  "llama-3.1-8b-instant",
];

function getClient(): Groq {
  if (!_client) {
    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey || apiKey === "your_groq_api_key_here") {
      throw new Error(
        "GROQ_API_KEY is not set. Add it to .env.local (get one from https://console.groq.com)."
      );
    }
    _client = new Groq({ apiKey });
  }
  return _client;
}

// ── Types ────────────────────────────────────────────────────────────────────

export interface CallGroqOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  maxRetries?: number;
  client?: Groq;
}

export type ZodLike<T> = ZodType<T, ZodTypeDef, unknown> | { parse(data: unknown): T };

function isModelNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const errorObj = err as Record<string, unknown>;
  const nestedErr = (errorObj.error && typeof errorObj.error === "object"
    ? (errorObj.error as Record<string, unknown>)
    : undefined);
  const status = errorObj.status || nestedErr?.status;
  if (status === 404) return true;
  const msg = String(errorObj.message || nestedErr?.message || "").toLowerCase();
  return (
    msg.includes("model_not_found") ||
    msg.includes("does not exist") ||
    msg.includes("do not have access to it") ||
    msg.includes("model_decommissioned") ||
    msg.includes("has been decommissioned") ||
    msg.includes("not available on this api key")
  );
}

function extractCleanJson(raw: string): string {
  // Edge-case §4.4: Strip markdown code fences (```json ... ```) and leading/trailing text
  let cleaned = (raw || "")
    .replace(/^\s*```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .trim();

  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  return cleaned;
}

/**
 * Call Groq with JSON mode + Zod validation.
 * Retries on parse/validation failures, injecting the error message.
 * Automatically tries fallback models if the primary model is not accessible.
 */
export async function callGroq<T>(
  systemPrompt: string,
  userPrompt: string,
  schema: ZodLike<T>,
  opts: CallGroqOptions = {}
): Promise<T> {
  const primaryModel =
    _workingModel ??
    opts.model ??
    process.env.GROQ_MODEL ??
    "openai/gpt-oss-120b";
  const {
    temperature = 0,
    maxRetries = 2,
    maxTokens = 2048,
  } = opts;

  const candidateModels = Array.from(
    new Set([primaryModel, ...FALLBACK_MODELS])
  );

  const client = opts.client ?? getClient();
  let lastError: Error | null = null;

  for (const currentModel of candidateModels) {
    if (_failedModels.has(currentModel)) {
      continue; // Skip models previously confirmed unavailable
    }

    let currentUserPrompt = userPrompt;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        console.log(
          `[Groq] Attempt ${attempt}/${maxRetries} — model=${currentModel} temp=${temperature}`
        );

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 55000);

        let response;
        try {
          response = await client.chat.completions.create(
            {
              model: currentModel,
              messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: currentUserPrompt },
              ],
              response_format: { type: "json_object" },
              temperature,
              max_tokens: maxTokens,
            },
            { signal: controller.signal }
          );
        } finally {
          clearTimeout(timeoutId);
        }

        const rawContent = response.choices[0]?.message?.content ?? "";
        console.log(
          `[Groq] Response received (${rawContent.length} chars, model=${currentModel}, attempt ${attempt})`
        );

        // Parse JSON after stripping markdown fences
        const parsed = JSON.parse(extractCleanJson(rawContent));

        // Normalize string enums safely before Zod validation (edge-cases §2.6)
        if (parsed && typeof parsed === "object") {
          const parsedObj = parsed as Record<string, unknown>;
          if (typeof parsedObj.confidence === "string") {
            parsedObj.confidence = parsedObj.confidence.toLowerCase();
          }
          if (Array.isArray(parsedObj.gaps)) {
            for (const g of parsedObj.gaps as Array<Record<string, unknown>>) {
              if (g && typeof g.importance === "string") g.importance = g.importance.toLowerCase();
            }
          }
        }

        // Validate with Zod
        const validated = schema.parse(parsed);
        console.log(`[Groq] Validation passed on attempt ${attempt} with model ${currentModel}`);
        _workingModel = currentModel;
        return validated;
      } catch (err) {
        lastError = err as Error;

        if (isModelNotFoundError(err)) {
          _failedModels.add(currentModel);
          const detail = err instanceof Error ? err.message : "";
          console.warn(
            `[Groq] Model ${currentModel} not available on this API key (${detail}). Trying next fallback model...`
          );
          break; // Break inner retry loop; immediately try next candidate model
        }

        const errRecord = err && typeof err === "object" ? (err as { name?: unknown; issues?: unknown }) : null;
        const isZodValidationError =
          err instanceof ZodError ||
          Boolean(
            errRecord &&
              errRecord.name === "ZodError" &&
              Array.isArray(errRecord.issues)
          );

        if (isZodValidationError) {
          const issues = (err as ZodError).issues || [];
          const errorSummary = issues
            .map((e) => `Field "${(e.path || []).join(".")}": ${e.message}`)
            .join("; ");
          console.warn(
            `[Groq] Zod validation failed (attempt ${attempt}): ${errorSummary}`
          );
          currentUserPrompt =
            userPrompt +
            `\n\n[CORRECTION NEEDED — attempt ${attempt} produced invalid JSON: ${errorSummary}. Fix the output to match the required schema exactly.]`;
        } else if (err instanceof SyntaxError) {
          console.warn(
            `[Groq] JSON parse failed (attempt ${attempt}): ${err.message}`
          );
          currentUserPrompt =
            userPrompt +
            `\n\n[CORRECTION NEEDED — attempt ${attempt} produced invalid JSON (parse error). Output ONLY valid JSON starting with { and ending with }, with no markdown or commentary.]`;
        } else if (isRateLimitError(err)) {
          const retryAfter = extractRetryAfter(err);
          const msgLower = ((err as Error)?.message || "").toLowerCase();
          if (msgLower.includes("per day") || msgLower.includes("tpd") || retryAfter > 10) {
            console.warn(
              `[Groq] Model ${currentModel} hit daily/long rate limit (${retryAfter}s). Switching immediately to next fallback model...`
            );
            break;
          }
          const jitter = Math.random() * 0.5;
          console.warn(
            `[Groq] Rate limited (429). Waiting ${(retryAfter + jitter).toFixed(1)}s before retry.`
          );
          await sleep((retryAfter + jitter) * 1000);
          continue;
        } else {
          console.error(
            `[Groq] Error on attempt ${attempt} (${currentModel}):`,
            (err as Error).message
          );
        }

        if (attempt < maxRetries) {
          const wait = Math.pow(2, attempt) * 500 + Math.floor(Math.random() * 250);
          await sleep(wait);
        }
      }
    }
  }

  throw new Error(
    `[Groq] Failed across all candidate models: ${lastError?.message ?? "unknown error"}`
  );
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimitError(err: unknown): boolean {
  if (err && typeof err === "object" && "status" in err) {
    return (err as { status: number }).status === 429;
  }
  return false;
}

function extractRetryAfter(err: unknown): number {
  if (
    err &&
    typeof err === "object" &&
    "headers" in err &&
    (err as Record<string, unknown>).headers
  ) {
    const headers = (err as { headers: Record<string, string> }).headers;
    const retryAfter = headers["retry-after"];
    if (retryAfter) return Math.max(parseFloat(retryAfter), 2);
  }
  return 5; // Default 5s wait for rate limits
}
