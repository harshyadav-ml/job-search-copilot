/**
 * middleware.ts — Edge middleware for auth & rate limiting on Tailoring APIs.
 *
 * Applies to /v1/* and /api/* (leaves /healthz untouched for container probes):
 *  - Constant-time Bearer SERVICE_TOKEN check (fails closed in production)
 *  - Sliding-window rate limiting on Groq-backed routes (/api/tailor-run, /v1/match, /v1/tailor-runs)
 *
 * Route handlers also enforce Node crypto.timingSafeEqual via lib/auth.ts.
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const rateLimit = new Map<string, { count: number; resetTime: number }>();

const RATE_LIMIT_WINDOW_MS = 60_000; // 1 minute

const ROUTE_LIMITS: Array<{ match: (pathname: string, method: string) => boolean; max: number }> = [
  { match: (p) => p === "/api/tailor-run", max: 5 },
  { match: (p) => p === "/v1/match", max: 20 },
  { match: (p, m) => p === "/v1/tailor-runs" && m === "POST", max: 15 },
];

const INSECURE_PLACEHOLDER_TOKENS = new Set([
  "dev_service_token",
  "dev_service_token_change_in_production",
  "copilot_secret_token_2026",
]);

function edgeTimingSafeEqual(aStr: string, bStr: string): boolean {
  const enc = new TextEncoder();
  const a = enc.encode(aStr);
  const b = enc.encode(bStr);
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

function resolveExpectedServiceToken(): string | null {
  const isProd = process.env.NODE_ENV === "production";
  const hasExplicit = Object.prototype.hasOwnProperty.call(process.env, "SERVICE_TOKEN");
  const raw = (process.env.SERVICE_TOKEN ?? "").trim();

  if (isProd) {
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

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname === "/healthz") {
    return NextResponse.next();
  }

  // 1. Verify SERVICE_TOKEN
  const expectedToken = resolveExpectedServiceToken();
  const authHeader = request.headers.get("authorization");
  const parts = authHeader?.trim().split(/\s+/) ?? [];
  const provided = parts.length === 2 && parts[0].toLowerCase() === "bearer" ? parts[1].trim() : "";

  if (!expectedToken || !provided || !edgeTimingSafeEqual(provided, expectedToken)) {
    return NextResponse.json(
      {
        schema_version: "1.0",
        request_id: request.headers.get("x-request-id") || "req_unauthorized",
        error: {
          code: "unauthorized",
          message: !expectedToken
            ? "Service authentication is not configured"
            : "Missing or invalid service bearer token",
          retryable: false,
        },
      },
      { status: 401 }
    );
  }

  // 2. Rate limiting on heavy Groq routes
  const rule = ROUTE_LIMITS.find((r) => r.match(pathname, request.method));
  if (rule) {
    const ip =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      request.headers.get("x-real-ip") ??
      "unknown";
    const key = `${ip}:${pathname}`;

    const now = Date.now();
    const entry = rateLimit.get(key);

    if (entry && now < entry.resetTime) {
      if (entry.count >= rule.max) {
        const retryAfterSec = Math.ceil((entry.resetTime - now) / 1000);
        return NextResponse.json(
          {
            schema_version: "1.0",
            request_id: request.headers.get("x-request-id") || "req_ratelimit",
            error: {
              code: "rate_limit_exceeded",
              message: "Too many requests. Please wait before trying again.",
              retryable: true,
              details: { retryAfterSeconds: retryAfterSec },
            },
          },
          {
            status: 429,
            headers: {
              "Retry-After": String(retryAfterSec),
              "X-RateLimit-Limit": String(rule.max),
              "X-RateLimit-Remaining": "0",
              "X-RateLimit-Reset": String(Math.ceil(entry.resetTime / 1000)),
            },
          }
        );
      }
      entry.count++;
    } else {
      rateLimit.set(key, {
        count: 1,
        resetTime: now + RATE_LIMIT_WINDOW_MS,
      });
    }
  }

  return NextResponse.next();
}

export const config = {
  // Run middleware on all v1 and api routes; keep /healthz accessible
  matcher: ["/v1/:path*", "/api/:path*"],
};
