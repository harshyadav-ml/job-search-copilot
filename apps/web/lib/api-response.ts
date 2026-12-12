/**
 * apps/web/lib/api-response.ts
 *
 * Consistent JSON response envelopes for Gateway API routes.
 */

import { NextResponse } from "next/server";
import { ErrorEnvelope } from "@copilot/contracts";
import { ServiceClientError } from "@/lib/clients/base";

export function jsonOk<T>(data: T, status = 200): NextResponse {
  return NextResponse.json(data, { status });
}

export function jsonError(
  code: string,
  message: string,
  status = 400,
  details?: Record<string, unknown>,
  requestId?: string
): NextResponse {
  const envelope: ErrorEnvelope = {
    schema_version: "1.0",
    request_id: requestId || `req_${Date.now()}`,
    error: {
      code,
      message,
      retryable: status >= 500 || status === 429,
      details,
    },
  };
  return NextResponse.json(envelope, { status });
}

export function jsonServiceError(
  err: unknown,
  fallbackCode: string,
  fallbackMessage: string,
  fallbackStatus = 500
): NextResponse {
  if (err instanceof ServiceClientError) {
    return jsonError(
      err.code,
      err.message,
      err.statusCode || fallbackStatus,
      err.details,
      err.requestId
    );
  }
  const error = err as { code?: string; statusCode?: number; message?: string };
  return jsonError(
    error?.code || fallbackCode,
    error?.message || fallbackMessage,
    error?.statusCode || fallbackStatus
  );
}
