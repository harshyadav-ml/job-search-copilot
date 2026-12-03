/**
 * services/tailoring/lib/response.ts
 *
 * Helpers for standard API envelopes and error responses matching Contract ②.
 */

import { NextResponse } from "next/server";
import crypto from "crypto";
import { type ErrorEnvelope } from "@copilot/contracts";

export function getRequestId(req?: Request): string {
  const headerId = req?.headers.get("x-request-id");
  if (headerId && headerId.trim()) {
    return headerId.trim();
  }
  return `req_${crypto.randomBytes(8).toString("hex")}`;
}

export function errorEnvelope(
  code: string,
  message: string,
  status: number,
  requestId: string,
  details?: Record<string, unknown>,
  retryable = false
): NextResponse<ErrorEnvelope> {
  const envelope: ErrorEnvelope = {
    schema_version: "1.0",
    request_id: requestId,
    error: {
      code,
      message,
      retryable: retryable || status >= 500,
      details,
    },
  };

  return NextResponse.json(envelope, { status });
}

export function jsonOk<T>(data: T, status = 200): NextResponse<T> {
  return NextResponse.json(data, { status });
}
