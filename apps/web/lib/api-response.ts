/**
 * apps/web/lib/api-response.ts
 *
 * Consistent JSON response envelopes for Gateway API routes.
 */

import { NextResponse } from "next/server";
import { ErrorEnvelope } from "@copilot/contracts";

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
