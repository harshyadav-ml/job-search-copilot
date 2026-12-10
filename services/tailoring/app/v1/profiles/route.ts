/**
 * services/tailoring/app/v1/profiles/route.ts
 *
 * Route: POST /v1/profiles
 * Parses resume once and persists candidate profile.
 * Implements Step 3.1 of Tailoring Specification.
 */

import { NextRequest } from "next/server";
import { z } from "zod";
import { createCandidateProfile } from "@/lib/orchestrator";
import { requireServiceAuth } from "@/lib/auth";
import { errorEnvelope, getRequestId, jsonOk } from "@/lib/response";

const CandidateInputSchema = z.object({
  name: z.string(),
  email: z.string().email(),
  portfolio_url: z.string().nullable().optional(),
  linkedin_url: z.string().nullable().optional(),
});

const CreateProfileRequestSchema = z.object({
  profile_id: z.string().optional(),
  candidate: CandidateInputSchema,
  resume_raw: z.string().min(10, "resume_raw must be at least 10 characters"),
  resume_format: z.enum(["text", "pdf", "json"]).default("text"),
  target_roles: z.array(z.string()).default([]),
  target_locations: z.array(z.string()).default([]),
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
