/**
 * apps/web/middleware.ts
 *
 * Lightweight single-user access gate for the Web/Gateway UI and /api/* routes.
 * Controlled by APP_ACCESS_KEY:
 *  - Local dev/test: passthrough unless APP_ACCESS_KEY is explicitly set.
 *  - Production: fails closed if APP_ACCESS_KEY is missing.
 */

import { NextRequest, NextResponse } from "next/server";
import { authorizeWebRequest } from "@/lib/web-auth";

const EXEMPT_PREFIXES = ["/_next/", "/favicon.ico", "/images/"];
const EXEMPT_EXACT = new Set(["/api/health", "/api/auth/session", "/unlock"]);

export async function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (
    EXEMPT_EXACT.has(pathname) ||
    EXEMPT_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  ) {
    return NextResponse.next();
  }

  const result = await authorizeWebRequest(request);
  if (result.authorized) {
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json(
      {
        schema_version: "1.0",
        request_id: request.headers.get("x-request-id") || "req_unauthorized",
        error: {
          code: "unauthorized",
          message:
            result.reason === "unconfigured"
              ? "Application access gate is not configured"
              : "Authentication required",
          retryable: false,
        },
      },
      { status: 401 }
    );
  }

  if (result.reason === "unconfigured") {
    return new NextResponse(
      "Access denied: APP_ACCESS_KEY must be configured in production.",
      {
        status: 401,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      }
    );
  }

  const unlockUrl = request.nextUrl.clone();
  unlockUrl.pathname = "/unlock";
  unlockUrl.search = "";
  const nextTarget = `${pathname}${search}`;
  if (nextTarget && nextTarget !== "/") {
    unlockUrl.searchParams.set("next", nextTarget);
  }
  return NextResponse.redirect(unlockUrl, 307);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|images/).*)"],
};
