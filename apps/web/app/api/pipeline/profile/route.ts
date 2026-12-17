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
import { checkRateLimit } from "@/lib/rate-limit";
import {
  getCandidateProfileAsync,
  upsertCandidateProfileAsync,
  resetUnreviewedMatchScoresAsync,
  resetStaleTailoringOnResumeChangeAsync,
} from "@/lib/storage/pipeline-db";
import { TailoringClient } from "@/lib/clients";
import { extractResumeSnapshot } from "@/lib/matching";
import { extractTextFromPdfBuffer, isCorruptOrBinaryResume } from "@/lib/pdf-extract";

const MAX_RESUME_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

function normalizeResumeText(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function POST(req: NextRequest) {
  const rate = checkRateLimit(req, 20, 60_000, "pipeline_profile_post");
  if (!rate.allowed) {
    return jsonError("rate_limit_exceeded", "Too many profile requests. Please slow down.", 429);
  }

  try {
    const contentType = req.headers.get("content-type") || "";
    let resumeText = "";
    let targetRoles: string[] = [];
    let profileId = "prof_default";
    let providedName: string | undefined;
    let providedEmail: string | undefined;

    if (contentType.includes("multipart/form-data")) {
      const contentLengthHeader = req.headers.get("content-length");
      if (contentLengthHeader) {
        const declaredLength = Number(contentLengthHeader);
        if (Number.isFinite(declaredLength) && declaredLength > MAX_RESUME_UPLOAD_BYTES + 1024 * 1024) {
          return jsonError(
            "file_too_large",
            "Uploaded file exceeds the 5 MB size limit.",
            413
          );
        }
      }

      const formData = await req.formData();
      const uploaded = formData.get("file");
      const formText = formData.get("resume_text");
      const formProfileId = formData.get("profile_id");
      const formName = formData.get("name");
      const formEmail = formData.get("email");
      const formRoles = formData.get("target_roles");

      if (typeof formProfileId === "string" && formProfileId.trim()) {
        profileId = formProfileId.trim();
      }
      if (typeof formName === "string" && formName.trim()) {
        providedName = formName.trim();
      }
      if (typeof formEmail === "string" && formEmail.trim()) {
        providedEmail = formEmail.trim();
      }
      if (typeof formRoles === "string" && formRoles.trim()) {
        try {
          const parsedRoles = JSON.parse(formRoles);
          if (Array.isArray(parsedRoles)) targetRoles = parsedRoles.map(String);
        } catch {
          targetRoles = formRoles.split(",").map((s) => s.trim()).filter(Boolean);
        }
      }

      if (uploaded && typeof uploaded === "object" && "arrayBuffer" in uploaded) {
        const fileObj = uploaded as File;
        if (typeof fileObj.size === "number" && fileObj.size > MAX_RESUME_UPLOAD_BYTES) {
          return jsonError(
            "file_too_large",
            "Uploaded file exceeds the 5 MB size limit.",
            413
          );
        }

        const fileName = (fileObj.name || "").toLowerCase();
        const fileType = (fileObj.type || "").toLowerCase();
        const buffer = Buffer.from(await fileObj.arrayBuffer());
        if (buffer.byteLength > MAX_RESUME_UPLOAD_BYTES) {
          return jsonError(
            "file_too_large",
            "Uploaded file exceeds the 5 MB size limit.",
            413
          );
        }

        if (fileType === "application/pdf" || fileName.endsWith(".pdf")) {
          resumeText = extractTextFromPdfBuffer(buffer);
          if (!resumeText || resumeText.trim().length < 50 || isCorruptOrBinaryResume(resumeText)) {
            return jsonError(
              "pdf_extraction_failed",
              "Could not extract readable text from this PDF (it may be scanned, image-based, or use an unsupported font encoding). Please copy and paste your resume text instead.",
              400
            );
          }
        } else if (fileType === "text/plain" || fileName.endsWith(".txt")) {
          resumeText = buffer.toString("utf8");
        } else {
          return jsonError(
            "validation_error",
            "Unsupported file type. Please upload a .pdf or .txt file, or paste your resume text.",
            400
          );
        }
      } else if (typeof formText === "string") {
        resumeText = formText;
      }
    } else {
      let body: Record<string, unknown>;
      try {
        body = await req.json();
      } catch {
        return jsonError("invalid_json", "Invalid JSON request body", 400);
      }
      resumeText = (body.resume_text || body.resume_raw || "") as string;
      targetRoles = Array.isArray(body.target_roles) ? body.target_roles.map(String) : [];
      profileId = (body.profile_id as string) || "prof_default";
      providedName = body.name as string | undefined;
      providedEmail = body.email as string | undefined;
    }

    resumeText = normalizeResumeText(resumeText);

    if (!resumeText) {
      return jsonError("validation_error", "Resume text is required. Please paste or upload your resume.", 400);
    }

    if (isCorruptOrBinaryResume(resumeText)) {
      return jsonError(
        "corrupt_resume_text",
        "The uploaded content appears to be raw binary or corrupted PDF bytes instead of readable text. Upload the .pdf file directly via the file picker or paste plain resume text.",
        400
      );
    }

    if (resumeText.length < 50) {
      return jsonError("validation_error", "Resume text is too short. Please provide your full resume.", 400);
    }

    const snapshot = extractResumeSnapshot(resumeText, {
      name: providedName,
      email: providedEmail,
    });

    const prevProfile = await getCandidateProfileAsync(profileId).catch(() => null);
    const resumeChanged = (prevProfile?.resume_raw || "").trim() !== resumeText.trim();

    await upsertCandidateProfileAsync({
      profile_id: profileId,
      candidate: { name: snapshot.name, email: snapshot.email },
      resume_raw: resumeText,
      target_roles: targetRoles,
    });

    // Eagerly sync updated resume to Tailoring Service so subsequent runs use it immediately
    let tailoringSynced = false;
    try {
      const tailoringClient = new TailoringClient();
      await tailoringClient.createProfile({
        profile_id: profileId,
        candidate: {
          name: snapshot.name,
          email: snapshot.email || "candidate@example.com",
          linkedin_url: snapshot.linkedin || null,
        },
        resume_raw: resumeText,
        resume_format: "text",
        target_roles: targetRoles,
      });
      tailoringSynced = true;
    } catch (syncErr) {
      console.warn("[POST /api/pipeline/profile] Tailoring profile sync deferred:", (syncErr as Error).message);
    }

    // Clear stale pre-scores & stale un-composed tailoring runs when resume changes
    if (resumeChanged) {
      await resetStaleTailoringOnResumeChangeAsync();
    } else {
      await resetUnreviewedMatchScoresAsync();
    }

    return jsonOk({
      profile_id: profileId,
      name: snapshot.name,
      email: snapshot.email,
      skills: snapshot.skills,
      resume_text: resumeText,
      resume_preview: resumeText.slice(0, 200) + (resumeText.length > 200 ? "..." : ""),
      resume_length: resumeText.length,
      has_resume: true,
      tailoring_synced: tailoringSynced,
      message: "Resume profile saved successfully.",
    }, 200);

  } catch (err) {
    const message = (err as Error).message || "Failed to save profile";
    console.error("[POST /api/pipeline/profile]", message);
    return jsonError("server_error", message, 500);
  }
}

export async function GET() {
  try {
    const profileId = "prof_default";
    const profile = await getCandidateProfileAsync(profileId);
    const defaultSenderName = process.env.SENDER_NAME?.trim() || "";
    const defaultSenderEmail = process.env.SMTP_USER?.trim() || "";

    if (
      !profile ||
      !profile.resume_raw ||
      profile.resume_raw.trim().length < 10 ||
      isCorruptOrBinaryResume(profile.resume_raw)
    ) {
      return jsonOk({
        profile_id: profileId,
        has_resume: false,
        corrupt_resume: Boolean(profile?.resume_raw && isCorruptOrBinaryResume(profile.resume_raw)),
        name: null,
        email: null,
        skills: [],
        resume_preview: null,
        default_sender: {
          name: defaultSenderName || "Candidate",
          email: defaultSenderEmail,
        },
      }, 200);
    }

    const snapshot = extractResumeSnapshot(profile.resume_raw, profile.candidate);

    return jsonOk({
      profile_id: profile.profile_id,
      has_resume: true,
      name: snapshot.name,
      email: snapshot.email,
      skills: snapshot.skills,
      resume_preview: profile.resume_raw.slice(0, 200) + (profile.resume_raw.length > 200 ? "..." : ""),
      resume_length: profile.resume_raw.length,
      default_sender: {
        name: defaultSenderName || snapshot.name,
        email: defaultSenderEmail || snapshot.email,
      },
    }, 200);

  } catch (err) {
    const message = (err as Error).message || "Failed to fetch profile";
    return jsonError("server_error", message, 500);
  }
}

export async function DELETE(req: NextRequest) {
  const rate = checkRateLimit(req, 20, 60_000, "pipeline_profile_delete");
  if (!rate.allowed) {
    return jsonError("rate_limit_exceeded", "Too many requests. Please slow down.", 429);
  }

  try {
    const profileId = "prof_default";
    await upsertCandidateProfileAsync({
      profile_id: profileId,
      candidate: { name: "Candidate", email: "candidate@example.com" },
      resume_raw: "",
      target_roles: [],
    });
    await resetStaleTailoringOnResumeChangeAsync();
    return jsonOk({
      profile_id: profileId,
      has_resume: false,
      message: "Resume cleared.",
    }, 200);
  } catch (err) {
    const message = (err as Error).message || "Failed to clear resume";
    return jsonError("server_error", message, 500);
  }
}
