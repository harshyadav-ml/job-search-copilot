/**
 * services/tailoring/app/v1/profiles/[id]/route.ts
 *
 * Route: GET /v1/profiles/[id]
 * Retrieves candidate profile by profile_id.
 * Implements Step 3.1 of Tailoring Specification.
 */

import { NextRequest } from "next/server";
import { getCandidateProfile } from "@/lib/orchestrator";
import { requireServiceAuth } from "@/lib/auth";
import { errorEnvelope, getRequestId, jsonOk } from "@/lib/response";

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const authError = requireServiceAuth(req);
  if (authError) return authError;

  const requestId = getRequestId(req);
  const profileId = params.id;

  if (!profileId) {
    return errorEnvelope("invalid_id", "Profile ID is required", 400, requestId);
  }

  try {
    const profile = await getCandidateProfile(profileId);
    if (!profile) {
      return errorEnvelope(
        "profile_not_found",
        `Candidate profile '${profileId}' not found`,
        404,
        requestId
      );
    }

    return jsonOk(profile, 200);
  } catch (err) {
    console.error(`[GET /v1/profiles/${profileId}] Error:`, err);
    return errorEnvelope(
      "internal_error",
      err instanceof Error ? err.message : "Failed to retrieve profile",
      500,
      requestId
    );
  }
}
