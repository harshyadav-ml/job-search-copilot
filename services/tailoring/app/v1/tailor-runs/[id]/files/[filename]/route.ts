/**
 * services/tailoring/app/v1/tailor-runs/[id]/files/[filename]/route.ts
 *
 * Route: GET /v1/tailor-runs/[id]/files/[filename]
 * Serves generated PDF artifacts (tailored-resume.pdf, comparison.pdf).
 * Implements Step 3.6 of Tailoring Specification.
 */

import { NextRequest, NextResponse } from "next/server";
import {
  ALLOWED_EXPORT_FILENAMES,
  RUN_ID_REGEX,
  buildExportFilename,
  generateServerPdfs,
  getCachedPdf,
  sanitizeContentDispositionFilename,
} from "@/lib/pdf-server";
import { getCandidateProfile, getTailorRun, getTailorRunForPdf } from "@/lib/orchestrator";
import { requireServiceAuth } from "@/lib/auth";
import { errorEnvelope, getRequestId } from "@/lib/response";

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string; filename: string } }
) {
  const authError = requireServiceAuth(req);
  if (authError) return authError;

  const requestId = getRequestId(req);
  const { id: runId, filename } = params;

  if (!runId || !filename) {
    return errorEnvelope("invalid_parameters", "Run ID and filename are required", 400, requestId);
  }

  if (!RUN_ID_REGEX.test(runId) || !ALLOWED_EXPORT_FILENAMES.has(filename)) {
    return errorEnvelope(
      "invalid_parameters",
      "Invalid run ID or unsupported export filename",
      400,
      requestId
    );
  }

  let cached = getCachedPdf(runId, filename);
  if (!cached) {
    try {
      const run = await getTailorRunForPdf(runId);
      const hasRenderableRun = Boolean(
        run &&
          (run.tailoredResume ||
            (run as { resumeProfile?: unknown }).resumeProfile)
      );
      if (run && hasRenderableRun) {
        await generateServerPdfs(
          runId,
          run as unknown as Parameters<typeof generateServerPdfs>[1]
        );
        cached = getCachedPdf(runId, filename);
      }
    } catch (regenErr) {
      console.warn(`[GET /v1/tailor-runs/${runId}/files/${filename}] Regeneration failed:`, regenErr);
    }
  }
  if (!cached) {
    return errorEnvelope(
      "file_not_found",
      `File '${filename}' not found for run '${runId}'`,
      404,
      requestId
    );
  }

  let derivedDownloadFilename = cached.downloadFilename;
  if (!derivedDownloadFilename) {
    try {
      const run = await getTailorRun(runId);
      const profile = run?.profile_id ? await getCandidateProfile(run.profile_id) : null;
      const candidateName =
        profile?.candidate?.name || profile?.resume_profile?.contact?.name;
      const docType = filename === "tailored-resume.pdf" ? "tailored" : "comparison";
      derivedDownloadFilename = buildExportFilename(
        candidateName,
        run?.jdProfile?.jobTitle,
        docType
      );
    } catch {
      derivedDownloadFilename = filename;
    }
  }

  const safeFilename = sanitizeContentDispositionFilename(
    derivedDownloadFilename || filename
  );

  return new NextResponse(cached.buffer as unknown as BodyInit, {
    status: 200,
    headers: {
      "Content-Type": cached.contentType || "application/pdf",
      "Content-Disposition": `attachment; filename="${safeFilename}"`,
      "Content-Length": cached.buffer.length.toString(),
      "Cache-Control": "no-store",
    },
  });
}
