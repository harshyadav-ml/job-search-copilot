/**
 * apps/web/app/api/pipeline/profile/route.ts
 *
 * Route: POST /api/pipeline/profile — Create or update the candidate profile with resume text.
 *        GET  /api/pipeline/profile — Get the current active candidate profile.
 *
 * The resume text is persisted in the candidate_profiles table so the tailoring
 * pipeline can parse and rewrite bullets against the user's ACTUAL resume,
 * not a hardcoded fallback.
 */

import { NextRequest } from "next/server";
import { jsonError, jsonOk } from "@/lib/api-response";
import { getDatabase } from "@/lib/storage/pipeline-db";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const resumeText: string = body.resume_text || body.resume_raw || "";
    const candidateName: string = body.name || "Candidate";
    const candidateEmail: string = body.email || "";
    const targetRoles: string[] = body.target_roles || [];

    if (!resumeText.trim()) {
      return jsonError("validation_error", "Resume text is required. Please paste or upload your resume.", 400);
    }

    if (resumeText.trim().length < 50) {
      return jsonError("validation_error", "Resume text is too short. Please provide your full resume.", 400);
    }

    const profileId = body.profile_id || "prof_default";

    const db = getDatabase();

    // Upsert into candidate_profiles
    db.prepare(`
      INSERT INTO candidate_profiles (profile_id, candidate, resume_raw, resume_format, target_roles, target_locations, updated_at)
      VALUES (?, ?, ?, 'text', ?, '[]', CURRENT_TIMESTAMP)
      ON CONFLICT(profile_id) DO UPDATE SET
        candidate = excluded.candidate,
        resume_raw = excluded.resume_raw,
        resume_format = excluded.resume_format,
        target_roles = excluded.target_roles,
        updated_at = CURRENT_TIMESTAMP
    `).run(
      profileId,
      JSON.stringify({ name: candidateName, email: candidateEmail }),
      resumeText,
      JSON.stringify(targetRoles)
    );

    return jsonOk({
      profile_id: profileId,
      name: candidateName,
      resume_length: resumeText.length,
      has_resume: true,
      message: "Resume profile saved successfully.",
    }, 200);

  } catch (err) {
    const message = (err as Error).message || "Failed to save profile";
    console.error("[POST /api/pipeline/profile]", message);
    return jsonError("server_error", message, 500);
  }
}

export async function GET(_req: NextRequest) {
  try {
    const db = getDatabase();
    const profileId = "prof_default";

    const row = db.prepare(
      "SELECT profile_id, candidate, resume_raw, target_roles FROM candidate_profiles WHERE profile_id = ?"
    ).get(profileId) as { profile_id: string; candidate: string; resume_raw: string; target_roles?: string } | undefined;

    if (!row || !row.resume_raw || row.resume_raw.trim().length < 10) {
      return jsonOk({
        profile_id: profileId,
        has_resume: false,
        name: null,
        resume_preview: null,
      }, 200);
    }

    let candidateData: { name?: string; email?: string } = {};
    try {
      candidateData = JSON.parse(row.candidate || "{}");
    } catch {}

    return jsonOk({
      profile_id: row.profile_id,
      has_resume: true,
      name: candidateData.name || "Candidate",
      resume_preview: row.resume_raw.slice(0, 200) + (row.resume_raw.length > 200 ? "..." : ""),
      resume_length: row.resume_raw.length,
    }, 200);

  } catch (err) {
    const message = (err as Error).message || "Failed to fetch profile";
    return jsonError("server_error", message, 500);
  }
}
