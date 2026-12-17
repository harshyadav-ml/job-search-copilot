/**
 * apps/web/app/api/pipeline/export.csv/route.ts
 *
 * Route: GET /api/pipeline/export.csv
 * Exports outreach and timeline events as CSV.
 * Columns: timestamp, recipient_email, company, role, subject, status, error_message, word_count, job_id, run_id, draft_id.
 */

import { NextRequest } from "next/server";
import { getEventsAsync, getJobsMetaMapAsync, getOutreachDraftsMapAsync } from "@/lib/storage/pipeline-db";
import { jsonError } from "@/lib/api-response";
import { checkRateLimit } from "@/lib/rate-limit";
import { sanitizeCsvCell } from "@/lib/csv";

export async function GET(req: NextRequest) {
  const rate = checkRateLimit(req, 20, 60_000, "pipeline_export_csv");
  if (!rate.allowed) {
    return jsonError("rate_limit_exceeded", "Too many export requests. Please slow down.", 429);
  }

  try {
    const url = new URL(req.url);
    const jobId = url.searchParams.get("job_id") || undefined;
    const events = await getEventsAsync(jobId, 500);

    // Filter to email events or state change events
    const emailEvents = events.filter((e) => e.service === "outreach" || e.type.startsWith("email."));

    const headers = [
      "timestamp",
      "recipient_email",
      "company",
      "role",
      "subject",
      "status",
      "error_message",
      "word_count",
      "job_id",
      "run_id",
      "draft_id",
    ];

    const [metaMap, draftsMap] = await Promise.all([
      getJobsMetaMapAsync(
        emailEvents.map((evt) => evt.job_id).filter((id): id is string => Boolean(id))
      ),
      getOutreachDraftsMapAsync(
        emailEvents
          .map((evt) => (evt.ref as Record<string, unknown> | undefined)?.draft_id)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      ),
    ]);

    const rows = emailEvents.map((evt) => {
      const p = (evt.payload || {}) as Record<string, unknown>;
      const job = evt.job_id ? metaMap.get(evt.job_id) ?? null : null;
      const ref = (evt.ref || {}) as Record<string, unknown>;
      const draftId = (ref.draft_id as string) || "";
      const draft = draftId ? draftsMap.get(draftId) ?? null : null;

      const recipientEmail = (p.recipient_email as string) || draft?.recipient_email || "";
      const company = job?.company || (p.company as string) || "";
      const role = job?.title || (p.role as string) || "";
      const subject = (p.subject as string) || draft?.subject || "";
      const status = p.dry_run === true ? `${(p.status as string) || evt.type} (dry_run)` : ((p.status as string) || evt.type);
      const errorMsg = evt.error ? (typeof evt.error === "string" ? evt.error : JSON.stringify(evt.error)) : "";
      const wordCount =
        p.word_count !== undefined
          ? String(p.word_count)
          : draft?.word_count !== undefined
          ? String(draft.word_count)
          : "";
      const jid = evt.job_id || "";
      const runId = (ref.run_id as string) || "";

      return [
        sanitizeCsvCell(evt.ts),
        sanitizeCsvCell(recipientEmail),
        sanitizeCsvCell(company),
        sanitizeCsvCell(role),
        sanitizeCsvCell(subject),
        sanitizeCsvCell(status),
        sanitizeCsvCell(errorMsg),
        sanitizeCsvCell(wordCount),
        sanitizeCsvCell(jid),
        sanitizeCsvCell(runId),
        sanitizeCsvCell(draftId),
      ].join(",");
    });

    const csvContent = [headers.join(","), ...rows].join("\n");

    return new Response(csvContent, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="outreach_timeline_${Date.now()}.csv"`,
      },
    });
  } catch (err) {
    const message = (err as Error).message || "Failed to export CSV timeline";
    return jsonError("export_failed", message, 500);
  }
}
