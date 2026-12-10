/**
 * apps/web/app/api/pipeline/jobs/[id]/stream/route.ts
 *
 * Route: GET /api/pipeline/jobs/[id]/stream
 * Server-Sent Events (SSE) endpoint for streaming asynchronous pipeline progress.
 * Implements Step 5.5 of implementation plan.
 */

import { NextRequest } from "next/server";
import { GatewayOrchestrator } from "@/lib/orchestrator";
import { getDetailedJobAsync } from "@/lib/storage/pipeline-db";

const orchestrator = new GatewayOrchestrator();

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const jobId = params.id;
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      let active = true;
      let count = 0;
      const maxTicks = 60; // 2 minutes max (60 * 2s)

      req.signal.addEventListener("abort", () => {
        active = false;
        try {
          controller.close();
        } catch {}
      });

      const intervalId = setInterval(async () => {
        if (!active || count++ >= maxTicks) {
          clearInterval(intervalId);
          try {
            controller.close();
          } catch {}
          return;
        }

        try {
          // Check progress if job is currently tailoring
          const detailed = await getDetailedJobAsync(jobId);
          if (!detailed) {
            controller.enqueue(encoder.encode(`event: error\ndata: ${JSON.stringify({ error: "job_not_found" })}\n\n`));
            clearInterval(intervalId);
            controller.close();
            return;
          }

          if (detailed.state === "tailoring" && detailed.run_id) {
            await orchestrator.checkTailorProgress(jobId).catch(() => {});
          }

          const current = await getDetailedJobAsync(jobId);
          const update = {
            job_id: jobId,
            state: current?.state,
            run_id: current?.run_id,
            run_status: (current?.run as { status?: string } | undefined)?.status,
            steps: (current?.run as { steps?: unknown } | undefined)?.steps,
            last_error: current?.last_error,
            timestamp: new Date().toISOString(),
          };

          controller.enqueue(encoder.encode(`event: progress\ndata: ${JSON.stringify(update)}\n\n`));

          // Terminal states for tailoring streaming
          if (
            current?.state !== "tailoring" &&
            current?.state !== "shortlisted" &&
            current?.state !== "discovered" &&
            current?.state !== "matched"
          ) {
            controller.enqueue(encoder.encode(`event: done\ndata: ${JSON.stringify(update)}\n\n`));
            clearInterval(intervalId);
            controller.close();
          }
        } catch (err) {
          controller.enqueue(encoder.encode(`event: error\ndata: ${JSON.stringify({ message: (err as Error).message })}\n\n`));
        }
      }, 2000);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
    },
  });
}
