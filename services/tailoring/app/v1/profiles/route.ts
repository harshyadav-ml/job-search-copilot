/**
 * services/tailoring/app/v1/profiles/route.ts
 *
 * Route: POST /v1/profiles
 * Parses resume once and persists candidate profile.
 * Implements Step 3.1 of Tailoring Specification.
 */

import { NextRequest } from "next/server";
import { z } from "zod";
import {
  CandidateProfileSchema,
  PROFILE_ID_REGEX,
} from "@copilot/contracts";
import { createCandidateProfile } from "@/lib/orchestrator";
import { requireServiceAuth } from "@/lib/auth";
import { errorEnvelope, getRequestId, jsonOk } from "@/lib/response";

const CreateProfileRequestSchema = CandidateProfileSchema.pick({
  candidate: true,
  resume_format: true,
  target_roles: true,
  target_locations: true,
}).extend({
  profile_id: z.string().regex(PROFILE_ID_REGEX).optional(),
  resume_raw: z.string().min(10, "resume_raw must be at least 10 characters"),
});

export async function POST(req: NextRequest) {
  const authError = requireServiceAuth(req);
  if (authError) return authError;

  const requestId = getRequestId(req);

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return errorEnvelope("invalid_json", "Invalid JSON request body", 400, requestId);
  }

  const parseResult = CreateProfileRequestSchema.safeParse(rawBody);
  if (!parseResult.success) {
    const errorDetails = parseResult.error.flatten();
    return errorEnvelope(
      "validation_error",
      "Invalid profile creation request",
      422,
      requestId,
      { field_errors: errorDetails.fieldErrors }
    );
  }

  try {
    const profile = await createCandidateProfile(parseResult.data);
    return jsonOk(profile, 201);
  } catch (err) {
    console.error("[POST /v1/profiles] Error creating profile:", err);
    return errorEnvelope(
      "profile_creation_failed",
      err instanceof Error ? err.message : "Failed to create candidate profile",
      500,
      requestId
    );
  }
}
