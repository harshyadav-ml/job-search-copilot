/**
 * apps/web/lib/clients/base.ts
 *
 * Base HTTP client for typed service-to-service communication.
 * Enforces:
 * - 60s AbortController timeout
 * - Service token header (Authorization: Bearer ...)
 * - Automatic request_id forwarding
 * - Retry on retryable: true or 503 errors with exponential backoff
 * - Typed Zod response parsing matching contracts
 */

import { z } from "zod";
import { ErrorEnvelopeSchema, ErrorEnvelope } from "@copilot/contracts";

export class ServiceClientError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;
  readonly requestId: string;

  constructor(
    message: string,
    code: string,
    statusCode: number,
    requestId: string,
    retryable = false,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "ServiceClientError";
    this.code = code;
    this.statusCode = statusCode;
    this.requestId = requestId;
    this.retryable = retryable;
    this.details = details;
  }
}

export interface ClientConfig {
  baseUrl: string;
  serviceToken?: string;
  timeoutMs?: number;
  maxRetries?: number;
  baseDelayMs?: number;
}

export interface RequestOptions extends Omit<RequestInit, "body"> {
  body?: unknown;
  requestId?: string;
  timeoutMs?: number;
  maxRetries?: number;
}

export class BaseServiceClient {
  protected readonly baseUrl: string;
  protected readonly serviceToken: string;
  protected readonly timeoutMs: number;
  protected readonly maxRetries: number;
  protected readonly baseDelayMs: number;

  constructor(config: ClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    const rawToken = (config.serviceToken || process.env.SERVICE_TOKEN || "").trim();
    this.serviceToken =
      rawToken || (process.env.NODE_ENV === "production" ? "" : "dev_service_token");
    this.timeoutMs = config.timeoutMs ?? 60000;
    this.maxRetries = config.maxRetries ?? 3;
    this.baseDelayMs = config.baseDelayMs ?? 500;
  }

  protected generateRequestId(): string {
    return `req_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
  }

  async request<T>(
    endpoint: string,
    options: RequestOptions = {},
    schema?: z.ZodType<T, any, any>
  ): Promise<T> {
    const requestId = options.requestId || this.generateRequestId();
    if (process.env.NODE_ENV === "production" && !this.serviceToken) {
      throw new ServiceClientError(
        "SERVICE_TOKEN must be configured in production",
        "config_error",
        500,
        requestId,
        false
      );
    }
    const url = `${this.baseUrl}${endpoint.startsWith("/") ? "" : "/"}${endpoint}`;
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const maxRetries = options.maxRetries ?? this.maxRetries;

    let attempt = 0;
    let lastError: unknown;

    while (attempt <= maxRetries) {
      attempt++;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const headers: Record<string, string> = {
          "Accept": "application/json",
          "Authorization": `Bearer ${this.serviceToken}`,
          "X-Request-Id": requestId,
        };

        let bodyPayload: BodyInit | undefined;
        if (options.body !== undefined) {
          headers["Content-Type"] = "application/json";
          bodyPayload = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
        }

        const fetchInit: RequestInit = {
          ...options,
          headers: {
            ...headers,
            ...(options.headers as Record<string, string>),
          },
          body: bodyPayload,
          signal: controller.signal,
        };

        const res = await fetch(url, fetchInit);
        clearTimeout(timeoutId);

        const contentType = res.headers.get("content-type") || "";
        const isJson = contentType.includes("application/json");

        if (!res.ok) {
          let errorData: ErrorEnvelope | null = null;
          let rawText = "";

          if (isJson) {
            try {
              const parsed = await res.json();
              const parsedError = ErrorEnvelopeSchema.safeParse(parsed);
              if (parsedError.success) {
                errorData = parsedError.data;
              } else if (parsed && typeof parsed === "object" && "detail" in parsed) {
                // FastAPI default error format
                errorData = {
                  schema_version: "1.0",
                  request_id: requestId,
                  error: {
                    code: String(res.status),
                    message: typeof parsed.detail === "string" ? parsed.detail : JSON.stringify(parsed.detail),
                    retryable: res.status >= 500 || res.status === 429,
                  },
                };
              }
            } catch {
              // Failed to parse JSON error
            }
          } else {
            rawText = await res.text().catch(() => "");
          }

          const errorCode = errorData?.error.code || `http_${res.status}`;
          const errorMessage = errorData?.error.message || rawText || `HTTP ${res.status} from ${endpoint}`;
          const isRetryable = errorData?.error.retryable ?? (res.status === 429 || res.status === 503 || res.status >= 500);

          const clientError = new ServiceClientError(
            errorMessage,
            errorCode,
            res.status,
            requestId,
            isRetryable,
            errorData?.error.details as Record<string, unknown> | undefined
          );

          if (isRetryable && attempt <= maxRetries) {
            const delay = this.baseDelayMs * Math.pow(2, attempt - 1);
            await new Promise((resolve) => setTimeout(resolve, delay));
            continue;
          }

          throw clientError;
        }

        if (res.status === 204) {
          return undefined as unknown as T;
        }

        if (!isJson) {
          const text = await res.text();
          return text as unknown as T;
        }

        const json = await res.json();

        if (schema) {
          return schema.parse(json);
        }
        return json as T;
      } catch (err) {
        clearTimeout(timeoutId);
        lastError = err;

        if (err instanceof ServiceClientError) {
          throw err;
        }

        const isAbort = (err as { name?: string })?.name === "AbortError";
        const causeCode = (err as { cause?: { code?: string } })?.cause?.code;
        const errCode = (err as { code?: string })?.code || causeCode;
        const isConnRefused = errCode === "ECONNREFUSED";
        const isNetwork = !isAbort && isConnRefused;
        const isRetryable = isAbort; // don't infinitely retry immediate connection refusal

        if (isRetryable && attempt <= maxRetries) {
          const delay = this.baseDelayMs * Math.pow(2, attempt - 1);
          await new Promise((resolve) => setTimeout(resolve, delay));
          continue;
        }

        const failureMsg = isAbort
          ? `Request timed out after ${timeoutMs}ms`
          : isConnRefused
            ? `Backend service unreachable at ${this.baseUrl} (ECONNREFUSED). Please ensure all microservices are running (run 'npm run dev' from the project root).`
            : (err as Error).message || "Unknown network error";

        throw new ServiceClientError(
          failureMsg,
          isAbort ? "timeout" : "network_error",
          504,
          requestId,
          false
        );
      }
    }

    throw lastError;
  }
}
