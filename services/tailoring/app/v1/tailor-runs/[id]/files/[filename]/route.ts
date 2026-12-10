/**
 * services/tailoring/app/v1/tailor-runs/[id]/files/[filename]/route.ts
 *
 * Route: GET /v1/tailor-runs/[id]/files/[filename]
 * Serves generated PDF artifacts (tailored-resume.pdf, tailoring-comparison.pdf).
 * Implements Step 3.6 of Tailoring Specification.
 */

import { NextRequest, NextResponse } from "next/server";
import { getCachedPdf } from "@/lib/pdf-server";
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

  const cached = getCachedPdf(runId, filename);
  if (!cached) {
    return errorEnvelope(
      "file_not_found",
      `File '${filename}' not found for run '${runId}'`,
      404,
      requestId
    );
  }

  return new NextResponse(cached.buffer as unknown as BodyInit, {
    status: 200,
    headers: {
      "Content-Type": cached.contentType || "application/pdf",
      "Content-Disposition": `inline; filename="${filename}"`,
      "Content-Length": cached.buffer.length.toString(),
      "Cache-Control": "public, max-age=3600",
    },
  });
}
