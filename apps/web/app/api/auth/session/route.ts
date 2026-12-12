/**
 * apps/web/app/api/auth/session/route.ts
 *
 * Exchanges APP_ACCESS_KEY for an HttpOnly HMAC-signed session cookie.
 */

import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  WEB_SESSION_COOKIE,
  createSignedSessionToken,
  isWebGateConfigured,
} from "@/lib/web-auth";
import { jsonError, jsonOk } from "@/lib/api-response";

function timingSafeSecretCompare(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = crypto.createHash("sha256").update(provided, "utf8").digest();
  const b = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

function isHttpsRequest(req: NextRequest): boolean {
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwardedProto) {
    return forwardedProto === "https";
  }
  return req.nextUrl.protocol === "https:";
}

export async function POST(req: NextRequest) {
  const rate = checkRateLimit(req, 10, 60_000, "auth_session");
  if (!rate.allowed) {
    return jsonError("rate_limit_exceeded", "Too many authentication attempts. Try again later.", 429);
  }

  const { enabled, accessKey } = isWebGateConfigured();
  if (!enabled) {
    return jsonOk({ authenticated: true, gate_enabled: false }, 200);
  }
  if (!accessKey) {
    return jsonError("unauthorized", "APP_ACCESS_KEY is not configured in production", 401);
  }

  let body: { access_key?: unknown };
  try {
    body = await req.json();
  } catch {
    return jsonError("invalid_json", "Invalid JSON body", 400);
  }

  const provided = typeof body?.access_key === "string" ? body.access_key.trim() : "";
  if (!timingSafeSecretCompare(provided, accessKey)) {
    return jsonError("unauthorized", "Invalid access key", 401);
  }

  const sessionToken = await createSignedSessionToken(accessKey);
  const res = NextResponse.json({ authenticated: true, gate_enabled: true }, { status: 200 });
  res.cookies.set(WEB_SESSION_COOKIE, sessionToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttpsRequest(req),
    path: "/",
    maxAge: 60 * 60 * 24 * 7,
  });
  return res;
}

export async function DELETE(req: NextRequest) {
  const res = NextResponse.json({ authenticated: false }, { status: 200 });
  res.cookies.set(WEB_SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttpsRequest(req),
    path: "/",
    maxAge: 0,
  });
  return res;
}
