import { jsonOk } from "@/lib/api-response";

function buildOutreachStatusTargets(primaryUrl: string): string[] {
  const clean = primaryUrl.replace(/\/+$/, "");
  const targets = [clean];
  try {
    const parsed = new URL(clean);
    if (parsed.hostname === "localhost") {
      parsed.hostname = "127.0.0.1";
      targets.push(parsed.toString().replace(/\/+$/, ""));
    } else if (parsed.hostname === "127.0.0.1") {
      parsed.hostname = "localhost";
      targets.push(parsed.toString().replace(/\/+$/, ""));
    }
  } catch {
    // Ignore malformed custom URL and try clean as-is
  }
  return Array.from(new Set(targets));
}

export async function GET() {
  const outreachUrl = (
    process.env.OUTREACH_URL ||
    process.env.OUTREACH_SERVICE_URL ||
    "http://127.0.0.1:8003"
  ).replace(/\/+$/, "");
  const serviceToken =
    process.env.SERVICE_TOKEN?.trim() ||
    (process.env.NODE_ENV === "production" ? "" : "dev_service_token");

  const headers: Record<string, string> = {};
  if (serviceToken) {
    headers.Authorization = `Bearer ${serviceToken}`;
  }

  const targets = buildOutreachStatusTargets(outreachUrl);
  for (const baseUrl of targets) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`${baseUrl}/v1/status`, {
        signal: controller.signal,
        headers,
        cache: "no-store",
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        return jsonOk(
          {
            outreach_online: true,
            dry_run_default: Boolean(data.dry_run ?? true),
            allow_live_dispatch: Boolean(data.allow_live_dispatch ?? false),
            daily_sends_remaining:
              typeof data.daily_sends_remaining === "number" ? data.daily_sends_remaining : 10,
            session_sends_remaining:
              typeof data.session_sends_remaining === "number" ? data.session_sends_remaining : 5,
            max_daily_sends:
              typeof data.max_daily_sends === "number" ? data.max_daily_sends : 10,
            max_session_sends:
              typeof data.max_session_sends === "number" ? data.max_session_sends : 5,
          },
          200
        );
      }
    } catch {
      clearTimeout(timer);
    }
  }

  return jsonOk(
    {
      outreach_online: false,
      dry_run_default: true,
      allow_live_dispatch: false,
      daily_sends_remaining: 10,
      session_sends_remaining: 5,
      max_daily_sends: 10,
      max_session_sends: 5,
    },
    200
  );
}
