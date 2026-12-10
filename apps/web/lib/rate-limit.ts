/**
 * apps/web/lib/rate-limit.ts
 *
 * In-memory sliding window rate limiter for Gateway mutating API routes.
 * Enforces request throttling per client IP.
 */

import { NextRequest } from "next/server";

interface RateLimitRecord {
  timestamps: number[];
}

const rateLimitStore = new Map<string, RateLimitRecord>();

// Periodically clean up expired entries
if (typeof setInterval !== "undefined") {
  const timer = setInterval(() => {
    const now = Date.now();
    rateLimitStore.forEach((record, key) => {
      record.timestamps = record.timestamps.filter((ts) => now - ts < 60000);
      if (record.timestamps.length === 0) {
        rateLimitStore.delete(key);
      }
    });
  }, 300000);
  if (timer.unref) {
    timer.unref();
  }
}

export function checkRateLimit(
  req: NextRequest,
  limit: number = 30,
  windowMs: number = 60000,
  bucket: string = "default"
): { allowed: boolean; remaining: number; resetMs: number } {
  // Allow test environments to bypass or control rate limits
  if (process.env.NODE_ENV === "test" && req.headers.get("x-bypass-ratelimit") === "true") {
    return { allowed: true, remaining: limit, resetMs: windowMs };
  }

  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "127.0.0.1";
  const key = `${ip}:${bucket}`;
  const now = Date.now();
  const windowStart = now - windowMs;

  let record = rateLimitStore.get(key);
  if (!record) {
    record = { timestamps: [] };
    rateLimitStore.set(key, record);
  }

  record.timestamps = record.timestamps.filter((ts) => ts > windowStart);

  if (record.timestamps.length >= limit) {
    const oldest = record.timestamps[0];
    const resetMs = Math.max(0, oldest + windowMs - now);
    return { allowed: false, remaining: 0, resetMs };
  }

  record.timestamps.push(now);
  return { allowed: true, remaining: limit - record.timestamps.length, resetMs: windowMs };
}

export function resetRateLimit(): void {
  rateLimitStore.clear();
}
