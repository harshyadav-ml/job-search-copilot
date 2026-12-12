/**
 * apps/web/app/api/pipeline/search/[id]/route.ts
 *
 * Route: GET /api/pipeline/search/[id]
 * Proxies search status; registers discovered jobs on completion.
 */

import { NextRequest } from "next/server";
import { GatewayOrchestrator } from "@/lib/orchestrator";
import { jsonOk, jsonServiceError } from "@/lib/api-response";

const orchestrator = new GatewayOrchestrator();

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const searchId = params.id;
    const url = new URL(req.url);
    const profileId = url.searchParams.get("profile_id") || undefined;

    const result = await orchestrator.pollSearch(searchId, profileId);
    return jsonOk(result, 200);
  } catch (err) {
    const message = (err as Error).message || "Failed to fetch search";
    console.error(`[api/pipeline/search/${params.id}] Error:`, message);
    const notFound = /not found/i.test(message);
    return jsonServiceError(
      err,
      notFound ? "not_found" : "search_poll_failed",
      "Failed to fetch search",
      notFound ? 404 : 500
    );
  }
}
