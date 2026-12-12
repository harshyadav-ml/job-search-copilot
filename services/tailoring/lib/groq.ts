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
const _failedModels = new Set<string>();
const _modelCooldownUntil = new Map<string, number>();

// Bounded in-process concurrency gate to prevent 429 bursts on Groq free/tier plans
let _activeLlmRequests = 0;
const _llmWaitQueue: Array<() => void> = [];

function getLlmMaxConcurrency(): number {
  const parsed = Number.parseInt(process.env.LLM_MAX_CONCURRENCY ?? "2", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 2;
  return Math.min(parsed, 8);
}

async function withLlmPermit<T>(fn: () => Promise<T>): Promise<T> {
  const limit = getLlmMaxConcurrency();
  if (_activeLlmRequests >= limit) {
    await new Promise<void>((resolve) => _llmWaitQueue.push(resolve));
  }
  _activeLlmRequests++;
  try {
    return await fn();
  } finally {
    _activeLlmRequests--;
    const next = _llmWaitQueue.shift();
    if (next) next();
  }
}

// Active JSON-capable Groq models
const FALLBACK_MODELS = [
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
  "qwen/qwen3.8-27b",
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

function isJsonValidateFailedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const errorObj = err as Record<string, unknown>;
  const nestedErr = (errorObj.error && typeof errorObj.error === "object"
    ? (errorObj.error as Record<string, unknown>)
    : undefined);
  const status = errorObj.status || nestedErr?.status;
  const code = String(errorObj.code || nestedErr?.code || "").toLowerCase();
  const msg = String(errorObj.message || nestedErr?.message || "").toLowerCase();
  return (
    code.includes("json_validate_failed") ||
    msg.includes("json_validate_failed") ||
    msg.includes("failed to generate json") ||
    msg.includes("failed_generation") ||
    (status === 400 && msg.includes("response_format"))
  );
}

/**
 * Call Groq with JSON mode + Zod validation.
 * Retries on parse/validation failures, injecting the error message.
 * Falls back cleanly to non-JSON-mode prompting if response_format hits json_validate_failed.
 * Automatically tries fallback models if the primary model is rate-limited or unavailable.
 */
export async function callGroq<T>(
  systemPrompt: string,
  userPrompt: string,
  schema: ZodLike<T>,
  opts: CallGroqOptions = {}
): Promise<T> {
  const primaryModel =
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

  const availableModels = candidateModels.filter((m) => !_failedModels.has(m));
  const now = Date.now();
  const readyModels = availableModels.filter((m) => ( _modelCooldownUntil.get(m) ?? 0 ) <= now);
  const cooledModels = availableModels.filter((m) => ( _modelCooldownUntil.get(m) ?? 0 ) > now)
    .sort((a, b) => (_modelCooldownUntil.get(a) ?? 0) - (_modelCooldownUntil.get(b) ?? 0));
  const orderedModels = [...readyModels, ...cooledModels];

  for (let mIdx = 0; mIdx < orderedModels.length; mIdx++) {
    const currentModel = orderedModels[mIdx];
    if (_failedModels.has(currentModel)) {
      continue;
    }

    const cooldownUntil = _modelCooldownUntil.get(currentModel) ?? 0;
    if (cooldownUntil > Date.now()) {
      const hasOtherReady = orderedModels
        .slice(mIdx + 1)
        .some((m) => !_failedModels.has(m) && (_modelCooldownUntil.get(m) ?? 0) <= Date.now());
      if (hasOtherReady) {
        continue;
      }
      const waitMs = Math.min(cooldownUntil - Date.now(), 15000);
      if (waitMs > 0) {
        console.warn(
          `[Groq] All models cooling down; waiting ${(waitMs / 1000).toFixed(1)}s before retrying ${currentModel}.`
        );
        await sleep(waitMs);
      }
    }

    let currentUserPrompt = userPrompt;
    let useJsonMode = true;
    let jsonFallbackUsed = false;

    const effectiveMaxTokens =
      /(?:gpt-oss|qwen3)/i.test(currentModel) ? Math.max(maxTokens, 4096) : maxTokens;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        console.log(
          `[Groq] Attempt ${attempt}/${maxRetries} — model=${currentModel} temp=${temperature} jsonMode=${useJsonMode}`
        );

        const response = await withLlmPermit(async () => {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 55000);
          try {
            return await client.chat.completions.create(
              {
                model: currentModel,
                messages: [
                  { role: "system", content: systemPrompt },
                  { role: "user", content: currentUserPrompt },
                ],
                ...(useJsonMode ? { response_format: { type: "json_object" } } : {}),
                temperature,
                max_tokens: effectiveMaxTokens,
              },
              { signal: controller.signal }
            );
          } finally {
            clearTimeout(timeoutId);
          }
        });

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
          if (typeof parsedObj.seniorityLevel === "string") {
            parsedObj.seniorityLevel = parsedObj.seniorityLevel.toLowerCase();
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

        if (isJsonValidateFailedError(err) && useJsonMode && !jsonFallbackUsed) {
          useJsonMode = false;
          jsonFallbackUsed = true;
          console.warn(
            `[Groq] ${currentModel} returned json_validate_failed; retrying immediately without response_format constraint...`
          );
          currentUserPrompt =
            userPrompt +
            "\n\n[CRITICAL FORMAT REQUIREMENT: Output ONLY a single valid JSON object starting with { and ending with }. Do NOT include markdown fences or any commentary.]";
          attempt--; // Preserve full retry budget for JSON/Zod recovery on fallback mode
          continue;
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
          _modelCooldownUntil.set(currentModel, Date.now() + Math.max(retryAfter, 5) * 1000);
          const hasHealthyFallback = orderedModels
            .slice(mIdx + 1)
            .some((m) => !_failedModels.has(m) && (_modelCooldownUntil.get(m) ?? 0) <= Date.now());
          if (hasHealthyFallback || msgLower.includes("per day") || msgLower.includes("tpd") || retryAfter > 10) {
            console.warn(
              `[Groq] Model ${currentModel} rate-limited (${retryAfter}s). Switching immediately to next fallback model...`
            );
            break;
          }
          const jitter = Math.random() * 0.5;
          if (attempt < maxRetries) {
            console.warn(
              `[Groq] Rate limited (429). Waiting ${(retryAfter + jitter).toFixed(1)}s before retry.`
            );
            await sleep((retryAfter + jitter) * 1000);
          }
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
    const rawHeaders = (err as { headers: unknown }).headers;
    let retryAfter: string | null | undefined;
    if (
      rawHeaders &&
      typeof rawHeaders === "object" &&
      "get" in rawHeaders &&
      typeof (rawHeaders as { get: unknown }).get === "function"
    ) {
      retryAfter = (rawHeaders as { get(name: string): string | null }).get("retry-after");
    } else if (rawHeaders && typeof rawHeaders === "object") {
      const hObj = rawHeaders as Record<string, unknown>;
      const val = hObj["retry-after"] ?? hObj["Retry-After"];
      retryAfter = typeof val === "string" ? val : typeof val === "number" ? String(val) : null;
    }
    if (retryAfter) {
      const parsed = parseFloat(retryAfter);
      if (Number.isFinite(parsed)) return Math.max(parsed, 2);
    }
  }
  return 5; // Default 5s wait for rate limits
}
