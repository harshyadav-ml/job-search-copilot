/**
 * apps/web/lib/web-auth.ts
 *
 * Edge-and-Node-compatible single-user access gate backed by APP_ACCESS_KEY.
 * - Production: fails closed if APP_ACCESS_KEY is unset.
 * - Local dev/test: seamless passthrough unless APP_ACCESS_KEY is explicitly set.
 * - Supports Authorization: Bearer, x-access-key, and HMAC-signed HttpOnly session cookies.
 */

import type { NextRequest } from "next/server";

export const WEB_SESSION_COOKIE = "copilot_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

const encoder = new TextEncoder();

export function isWebGateConfigured(): { enabled: boolean; accessKey: string | null } {
  const isProd = process.env.NODE_ENV === "production";
  const key = (process.env.APP_ACCESS_KEY ?? "").trim() || null;
  // In production, gate is ALWAYS enforced (fail-closed when key is missing).
  // In development/test, gate is active only when APP_ACCESS_KEY is configured.
  return {
    enabled: isProd || key !== null,
    accessKey: key,
  };
}

export async function timingSafeKeyMatch(provided: string, expected: string): Promise<boolean> {
  if (!provided || !expected) return false;
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const a = new Uint8Array(hashA);
  const b = new Uint8Array(hashB);
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function importHmacKey(secret: string, usages: KeyUsage[]): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    usages
  );
}

function bytesToHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!/^[a-f0-9]+$/i.test(hex) || hex.length % 2 !== 0) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function createSignedSessionToken(secret: string, ttlSeconds = SESSION_TTL_SECONDS): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `copilot_session:${exp}`;
  const key = await importHmacKey(secret, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return `${exp}.${bytesToHex(sig)}`;
}

export async function verifySignedSessionToken(token: string, secret: string): Promise<boolean> {
  if (!token || !secret) return false;
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0) return false;

  const expStr = token.slice(0, dotIdx);
  const sigHex = token.slice(dotIdx + 1);
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
    return false;
  }

  const sigBytes = hexToBytes(sigHex);
  if (!sigBytes) return false;

  const key = await importHmacKey(secret, ["verify"]);
  const payload = `copilot_session:${expStr}`;
  const sigBuffer = new ArrayBuffer(sigBytes.byteLength);
  new Uint8Array(sigBuffer).set(sigBytes);
  return crypto.subtle.verify("HMAC", key, sigBuffer, encoder.encode(payload));
}

export async function authorizeWebRequest(
  req: NextRequest
): Promise<{ authorized: boolean; reason?: "unconfigured" | "unauthorized" }> {
  const { enabled, accessKey } = isWebGateConfigured();
  if (!enabled) {
    return { authorized: true };
  }
  if (!accessKey) {
    return { authorized: false, reason: "unconfigured" };
  }

  // 1. Authorization: Bearer <key>
  const authHeader = req.headers.get("authorization");
  if (authHeader) {
    const parts = authHeader.trim().split(/\s+/);
    if (parts.length === 2 && parts[0].toLowerCase() === "bearer") {
      if (await timingSafeKeyMatch(parts[1].trim(), accessKey)) {
        return { authorized: true };
      }
    }
  }

  // 2. x-access-key header
  const xKey = req.headers.get("x-access-key")?.trim();
  if (xKey && (await timingSafeKeyMatch(xKey, accessKey))) {
    return { authorized: true };
  }

  // 3. HttpOnly signed session cookie
  const cookieToken = req.cookies.get(WEB_SESSION_COOKIE)?.value;
  if (cookieToken && (await verifySignedSessionToken(cookieToken, accessKey))) {
    return { authorized: true };
  }

  return { authorized: false, reason: "unauthorized" };
}
