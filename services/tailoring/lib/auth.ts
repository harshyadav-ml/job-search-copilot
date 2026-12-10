/**
 * services/tailoring/lib/auth.ts
 *
 * Fail-closed SERVICE_TOKEN verification for Tailoring Service route handlers.
 * Uses constant-time SHA-256 digest comparison via crypto.timingSafeEqual.
 */

import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { errorEnvelope, getRequestId } from "./response";

const INSECURE_PLACEHOLDER_TOKENS = new Set([
  "dev_service_token",
  "dev_service_token_change_in_production",
  "copilot_secret_token_2026",
]);

function isProductionEnv(): boolean {
  return (
    process.env.NODE_ENV === "production" ||
    process.env.ENV === "production" ||
    process.env.ENVIRONMENT === "production"
  );
}

/**
 * Resolve expected SERVICE_TOKEN.
 * Fails closed in production if missing or set to a placeholder literal.
 */
export function getExpectedServiceToken(): string | null {
  const hasExplicit = Object.prototype.hasOwnProperty.call(process.env, "SERVICE_TOKEN");
  const raw = (process.env.SERVICE_TOKEN ?? "").trim();

  if (isProductionEnv()) {
    if (!raw || INSECURE_PLACEHOLDER_TOKENS.has(raw)) {
      return null;
    }
    return raw;
  }

  if (hasExplicit) {
    return raw || null;
  }

  return "dev_service_token";
}

/**
 * Constant-time string comparison using SHA-256 digests + crypto.timingSafeEqual.
 */
export function timingSafeTokenEqual(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = crypto.createHash("sha256").update(provided, "utf8").digest();
  const b = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * Verify Authorization: Bearer <SERVICE_TOKEN> header.
 * Returns null if valid, or a 401 ErrorEnvelope NextResponse if rejected.
 */
export function requireServiceAuth(req: NextRequest): NextResponse | null {
  const requestId = getRequestId(req);
  const expected = getExpectedServiceToken();

  if (!expected) {
    return errorEnvelope(
      "unauthorized",
      "Service authentication is not configured",
      401,
      requestId
    );
  }

  const authHeader = req.headers.get("authorization");
  if (!authHeader) {
    return errorEnvelope(
      "unauthorized",
      "Missing Authorization header",
      401,
      requestId
    );
  }

  const parts = authHeader.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0].toLowerCase() !== "bearer") {
    return errorEnvelope(
      "unauthorized",
      "Malformed Authorization header; expected Bearer token",
      401,
      requestId
    );
  }

  const provided = parts[1].trim();
  if (!timingSafeTokenEqual(provided, expected)) {
    return errorEnvelope(
      "unauthorized",
      "Invalid service token",
      401,
      requestId
    );
  }

  return null;
}
