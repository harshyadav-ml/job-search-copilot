/**
 * apps/web/lib/url-helper.ts
 *
 * Sanitizes and normalizes job URLs to ensure they are always valid, safe,
 * external HTTP/HTTPS links that navigate to the actual opportunity, preventing:
 *  1. Opening the current app page in a new tab (caused by href="", "#", or undefined)
 *  2. 404 errors on localhost (caused by relative paths like /job-listings/... or /remote-jobs/...)
 *  3. Non-navigable placeholder/example.com domains
 */

export interface JobUrlInput {
  url?: string | null;
  apply_url?: string | null;
  source?: string | null;
  title?: string | null;
  company?: string | null;
  location?: string | null;
}

const BARE_PLATFORM_DOMAINS = new Set([
  "https://www.naukri.com",
  "https://www.naukri.com/",
  "https://naukri.com",
  "https://naukri.com/",
  "http://www.naukri.com",
  "http://www.naukri.com/",
  "https://wellfound.com",
  "https://wellfound.com/",
  "http://wellfound.com",
  "http://wellfound.com/",
  "https://remoteok.com",
  "https://remoteok.com/",
  "https://remoteok.io",
  "https://remoteok.io/",
  "http://remoteok.com",
  "http://remoteok.com/",
]);

/**
 * Returns a guaranteed absolute, external HTTPS URL for the job listing.
 * If the job URL is empty, relative, bare domain, or placeholder, generates
 * a targeted search query URL on the platform for that specific title and company.
 */
export function getSafeJobUrl(job: JobUrlInput | null | undefined): string {
  if (!job) return "";

  const title = (job.title || "").trim();
  const company = (job.company || "").trim();
  const source = (job.source || "").toLowerCase().trim();
  let rawUrl = (job.apply_url || job.url || "").trim();

  // If URL is completely empty, "#", root "/", or a generic placeholder
  const isInvalidOrPlaceholder =
    !rawUrl ||
    rawUrl === "#" ||
    rawUrl === "/" ||
    rawUrl.toLowerCase().includes("example.com") ||
    rawUrl.toLowerCase().includes("placeholder") ||
    rawUrl.toLowerCase() === "null" ||
    rawUrl.toLowerCase() === "undefined";

  if (isInvalidOrPlaceholder) {
    return generatePlatformSearchUrl(source, title, company);
  }

  // Explicitly reject dangerous URI schemes (including whitespace/control-char obfuscated variants)
  const schemeCheck = rawUrl.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
  if (
    schemeCheck.startsWith("javascript:") ||
    schemeCheck.startsWith("data:") ||
    schemeCheck.startsWith("vbscript:")
  ) {
    return "";
  }

  // Handle protocol-relative URL (e.g. //remoteok.com/...)
  if (rawUrl.startsWith("//")) {
    rawUrl = `https:${rawUrl}`;
  }

  // Handle missing protocol or relative paths
  if (!rawUrl.startsWith("http://") && !rawUrl.startsWith("https://")) {
    if (
      rawUrl.startsWith("www.") ||
      rawUrl.startsWith("naukri.com") ||
      rawUrl.startsWith("wellfound.com") ||
      rawUrl.startsWith("remoteok.com") ||
      rawUrl.startsWith("remoteok.io")
    ) {
      rawUrl = `https://${rawUrl}`;
    } else {
      // Relative path e.g. /job-listings-... or /remote-jobs/...
      const cleanPath = rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`;
      if (source === "naukri" || rawUrl.includes("job-listings")) {
        rawUrl = `https://www.naukri.com${cleanPath}`;
      } else if (source === "wellfound" || rawUrl.includes("/jobs/") || rawUrl.includes("/role/")) {
        rawUrl = `https://wellfound.com${cleanPath}`;
      } else if (source === "remoteok" || rawUrl.includes("remote-jobs")) {
        rawUrl = `https://remoteok.com${cleanPath}`;
      } else {
        rawUrl = `https://${rawUrl.replace(/^\/+/, "")}`;
      }
    }
  }

  // If the resolved URL is merely the root homepage of a job platform, fallback to search query
  const cleanTrimmed = rawUrl.toLowerCase().replace(/\/$/, "");
  if (BARE_PLATFORM_DOMAINS.has(cleanTrimmed)) {
    return generatePlatformSearchUrl(source, title, company);
  }

  return rawUrl;
}

function generatePlatformSearchUrl(source: string, title: string, company: string): string {
  const query = `${title} ${company}`.trim();
  const encodedQuery = encodeURIComponent(query);
  const encodedTitle = encodeURIComponent(title || "engineer");

  if (source === "naukri") {
    return `https://www.naukri.com/jobs-in-india?k=${encodedQuery || "software%20developer"}`;
  }
  if (source === "wellfound") {
    return `https://wellfound.com/jobs?q=${encodedQuery || "startup"}`;
  }
  if (source === "remoteok") {
    return `https://remoteok.com/remote-jobs?q=${encodedTitle}`;
  }

  // Generic fallback: direct Google search to the job posting
  return `https://www.google.com/search?q=${encodeURIComponent(`${query} job ${source}`.trim())}`;
}
