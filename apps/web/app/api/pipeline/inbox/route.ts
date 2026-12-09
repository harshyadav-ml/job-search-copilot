/**
 * apps/web/app/api/pipeline/inbox/route.ts
 *
 * Route: GET /api/pipeline/inbox
 * Returns the human review inbox (items in tailored, composed, compose_blocked).
 */

import { NextRequest } from "next/server";
import { buildInboxAsync } from "@/lib/master-run";
import { jsonError, jsonOk } from "@/lib/api-response";

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const profileId = url.searchParams.get("profile_id") || undefined;
    const inbox = await buildInboxAsync(profileId);

    return jsonOk({ inbox, count: inbox.length }, 200);
  } catch (err) {
    const message = (err as Error).message || "Failed to fetch inbox";
    return jsonError("server_error", message, 500);
  }
}
