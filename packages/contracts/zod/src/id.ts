import * as crypto from "node:crypto";

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "ref",
  "source",
  "fbclid",
  "gclid",
  "msclkid",
  "mc_eid",
  "_ga",
  "_gl",
]);

/**
 * Normalizes a URL:
 * - Lowercases scheme and host
 * - Removes standard ports (80 for http, 443 for https)
 * - Collapses redundant slashes and strips trailing slash from pathname
 * - Strips tracking query parameters and sorts remaining query parameters
 * - Strips hash/fragment
 */
export function normalize_url(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== "string") {
    return "";
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return "";
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "";
  }

  const scheme = parsed.protocol.toLowerCase();
  if (scheme !== "http:" && scheme !== "https:") {
    return "";
  }

  let host = parsed.hostname.toLowerCase();
  let port = parsed.port;
  if ((scheme === "http:" && port === "80") || (scheme === "https:" && port === "443")) {
    port = "";
  }
  const hostWithPort = port ? `${host}:${port}` : host;

  // Collapse redundant slashes in pathname
  let pathname = parsed.pathname.replace(/\/+/g, "/");
  if (pathname.length > 1 && pathname.endsWith("/")) {
    pathname = pathname.slice(0, -1);
  } else if (!pathname) {
    pathname = "/";
  }

  // Filter and sort query parameters
  const queryEntries: [string, string][] = [];
  parsed.searchParams.forEach((value, key) => {
    if (!TRACKING_PARAMS.has(key.toLowerCase())) {
      queryEntries.push([key, value]);
    }
  });

  queryEntries.sort((a, b) => {
    if (a[0] === b[0]) {
      return a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0;
    }
    return a[0] < b[0] ? -1 : 1;
  });

  let search = "";
  if (queryEntries.length > 0) {
    const params = new URLSearchParams();
    for (const [k, v] of queryEntries) {
      params.append(k, v);
    }
    search = `?${params.toString()}`;
  }

  return `${scheme}//${hostWithPort}${pathname}${search}`;
}

export interface JobIdFallback {
  company: string;
  title: string;
  source: string;
}

/**
 * Mints canonical job_id = "job_" + sha256(normalized_url)[:16]
 * Falls back to sha256(fallback:company|title|source)[:16] if URL is absent or invalid.
 */
export function mint_job_id(url?: string | null, fallback?: JobIdFallback | null): string {
  let target = "";
  if (url && typeof url === "string") {
    target = normalize_url(url);
  }

  if (!target && fallback) {
    const comp = (fallback.company || "").trim().toLowerCase();
    const tit = (fallback.title || "").trim().toLowerCase();
    const src = (fallback.source || "").trim().toLowerCase();
    if (comp || tit || src) {
      target = `fallback:${comp}|${tit}|${src}`;
    }
  }

  if (!target) {
    throw new Error("Cannot mint job_id: both valid URL and fallback fields are missing");
  }

  const hash = crypto.createHash("sha256").update(target, "utf8").digest("hex");
  return `job_${hash.slice(0, 16)}`;
}
