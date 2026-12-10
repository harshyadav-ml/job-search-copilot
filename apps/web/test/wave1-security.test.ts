/**
 * apps/web/test/wave1-security.test.ts
 *
 * Wave 1 Security Hardening Verification:
 * - SEC-01: Single-user APP_ACCESS_KEY web gate (dev passthrough, prod fail-closed, headers & HttpOnly cookie)
 * - SEC-01: BaseServiceClient fails closed in production without SERVICE_TOKEN (no hardcoded fallback)
 * - SEC-04: Postgres TLS configuration removes rejectUnauthorized: false and supports DB_CA_CERT
 * - SEC-10: Per-bucket rate limiting on search, match, master-run, profile, timeline, export
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { middleware } from "../middleware.js";
import { createSignedSessionToken, WEB_SESSION_COOKIE } from "../lib/web-auth.js";
import { BaseServiceClient, ServiceClientError } from "../lib/clients/base.js";
import { resolvePgSslConfig } from "../lib/storage/pipeline-db.js";
import { checkRateLimit, resetRateLimit } from "../lib/rate-limit.js";

test("SEC-01 Web App Gate: seamless passthrough in development when APP_ACCESS_KEY is unset", async () => {
  const prevEnv = process.env.NODE_ENV;
  const prevKey = process.env.APP_ACCESS_KEY;
  try {
    (process.env as Record<string, string | undefined>).NODE_ENV = "development";
    delete process.env.APP_ACCESS_KEY;

    const apiRes = await middleware(new NextRequest("http://localhost:3000/api/pipeline/jobs"));
    assert.equal(apiRes.status, 200);
    assert.equal(apiRes.headers.get("x-middleware-next"), "1");
  } finally {
    (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
    if (prevKey === undefined) delete process.env.APP_ACCESS_KEY;
    else process.env.APP_ACCESS_KEY = prevKey;
  }
});

test("SEC-01 Web App Gate: fails closed in production when APP_ACCESS_KEY is missing, while keeping /api/health open", async () => {
  const prevEnv = process.env.NODE_ENV;
  const prevKey = process.env.APP_ACCESS_KEY;
  try {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    delete process.env.APP_ACCESS_KEY;

    const apiRes = await middleware(new NextRequest("http://localhost:3000/api/pipeline/jobs"));
    assert.equal(apiRes.status, 401);

    const uiRes = await middleware(new NextRequest("http://localhost:3000/shortlist"));
    assert.equal(uiRes.status, 401);

    const healthRes = await middleware(new NextRequest("http://localhost:3000/api/health"));
    assert.equal(healthRes.headers.get("x-middleware-next"), "1");
  } finally {
    (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
    if (prevKey === undefined) delete process.env.APP_ACCESS_KEY;
    else process.env.APP_ACCESS_KEY = prevKey;
  }
});

test("SEC-01 Web App Gate: accepts Bearer header, x-access-key header, and signed HttpOnly session cookie", async () => {
  const prevEnv = process.env.NODE_ENV;
  const prevKey = process.env.APP_ACCESS_KEY;
  const secret = "super_secure_access_key_12345";
  try {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    process.env.APP_ACCESS_KEY = secret;

    // Missing auth -> 401 on API, 307 redirect to /unlock on UI
    const unauthApi = await middleware(new NextRequest("http://localhost:3000/api/pipeline/jobs"));
    assert.equal(unauthApi.status, 401);

    const unauthUi = await middleware(new NextRequest("http://localhost:3000/timeline"));
    assert.equal(unauthUi.status, 307);
    assert.ok(unauthUi.headers.get("location")?.includes("/unlock"));

    // Wrong key -> 401
    const wrongBearer = await middleware(
      new NextRequest("http://localhost:3000/api/pipeline/jobs", {
        headers: { Authorization: "Bearer wrong_key" },
      })
    );
    assert.equal(wrongBearer.status, 401);

    // Valid Bearer header -> allowed
    const validBearer = await middleware(
      new NextRequest("http://localhost:3000/api/pipeline/jobs", {
        headers: { Authorization: `Bearer ${secret}` },
      })
    );
    assert.equal(validBearer.headers.get("x-middleware-next"), "1");

    // Valid x-access-key header -> allowed
    const validHeader = await middleware(
      new NextRequest("http://localhost:3000/api/pipeline/jobs", {
        headers: { "x-access-key": secret },
      })
    );
    assert.equal(validHeader.headers.get("x-middleware-next"), "1");

    // Valid signed cookie -> allowed
    const cookieToken = await createSignedSessionToken(secret);
    const validCookieReq = new NextRequest("http://localhost:3000/timeline", {
      headers: { cookie: `${WEB_SESSION_COOKIE}=${cookieToken}` },
    });
    const validCookieRes = await middleware(validCookieReq);
    assert.equal(validCookieRes.headers.get("x-middleware-next"), "1");
  } finally {
    (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
    if (prevKey === undefined) delete process.env.APP_ACCESS_KEY;
    else process.env.APP_ACCESS_KEY = prevKey;
  }
});

test("SEC-01 Client Fail-Closed: BaseServiceClient rejects missing SERVICE_TOKEN in production", async () => {
  const prevEnv = process.env.NODE_ENV;
  const prevToken = process.env.SERVICE_TOKEN;
  try {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    delete process.env.SERVICE_TOKEN;

    const client = new BaseServiceClient({ baseUrl: "http://127.0.0.1:8001" });
    await assert.rejects(
      () => client.request("/v1/searches"),
      (err: unknown) => err instanceof ServiceClientError && err.code === "config_error"
    );
  } finally {
    (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
    if (prevToken === undefined) delete process.env.SERVICE_TOKEN;
    else process.env.SERVICE_TOKEN = prevToken;
  }
});

test("SEC-04 DB TLS: remote Postgres requires rejectUnauthorized=true and supports DB_CA_CERT", () => {
  const prevCa = process.env.DB_CA_CERT;
  const prevRoot = process.env.PGSSLROOTCERT;
  try {
    delete process.env.DB_CA_CERT;
    delete process.env.PGSSLROOTCERT;

    const remoteSsl = resolvePgSslConfig("postgresql://user:pw@db.example.supabase.com:5432/postgres?sslmode=require");
    assert.deepEqual(remoteSsl, { rejectUnauthorized: true });

    const localSsl = resolvePgSslConfig("postgresql://user:pw@localhost:5432/job_pipeline");
    assert.equal(localSsl, undefined);

    process.env.DB_CA_CERT = "-----BEGIN CERTIFICATE-----\\nTESTCERT\\n-----END CERTIFICATE-----";
    const caSsl = resolvePgSslConfig("postgresql://user:pw@db.example.supabase.com:5432/postgres");
    assert.equal(caSsl?.rejectUnauthorized, true);
    assert.ok(caSsl?.ca?.includes("\nTESTCERT\n"));
  } finally {
    if (prevCa === undefined) delete process.env.DB_CA_CERT;
    else process.env.DB_CA_CERT = prevCa;
    if (prevRoot === undefined) delete process.env.PGSSLROOTCERT;
    else process.env.PGSSLROOTCERT = prevRoot;
  }
});

test("SEC-10 Rate Limiting: bucketed rate limits isolate and enforce limits per route", () => {
  resetRateLimit();
  const req = new NextRequest("http://localhost:3000/api/pipeline/search");
  assert.equal(checkRateLimit(req, 2, 60_000, "bucket_a").allowed, true);
  assert.equal(checkRateLimit(req, 2, 60_000, "bucket_a").allowed, true);
  assert.equal(checkRateLimit(req, 2, 60_000, "bucket_a").allowed, false);
  // Different bucket stays unaffected
  assert.equal(checkRateLimit(req, 2, 60_000, "bucket_b").allowed, true);
});
