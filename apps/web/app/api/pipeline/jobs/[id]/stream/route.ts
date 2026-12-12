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
      let closed = false;
      let count = 0;
      const maxTicks = 60; // 2 minutes max (60 * 2s)
      let intervalId: ReturnType<typeof setInterval> | null = null;

      const closeStream = () => {
        active = false;
        if (intervalId) {
          clearInterval(intervalId);
          intervalId = null;
        }
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {}
        }
      };

      const safeEnqueue = (chunk: string) => {
        if (!active || closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closeStream();
        }
      };

      req.signal.addEventListener("abort", closeStream);

      const tick = async () => {
        if (!active || closed || count++ >= maxTicks) {
          closeStream();
          return;
        }

        try {
          const detailed = await getDetailedJobAsync(jobId);
          if (!active || closed) return;
          if (!detailed) {
            safeEnqueue(`event: error\ndata: ${JSON.stringify({ error: "job_not_found" })}\n\n`);
            closeStream();
            return;
          }

          if (detailed.state === "tailoring" && detailed.run_id) {
            await orchestrator.checkTailorProgress(jobId).catch(() => {});
          }
          if (!active || closed) return;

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

          safeEnqueue(`event: progress\ndata: ${JSON.stringify(update)}\n\n`);

          if (
            current?.state !== "tailoring" &&
            current?.state !== "shortlisted" &&
            current?.state !== "discovered" &&
            current?.state !== "matched"
          ) {
            safeEnqueue(`event: done\ndata: ${JSON.stringify(update)}\n\n`);
            closeStream();
          }
        } catch (err) {
          safeEnqueue(`event: error\ndata: ${JSON.stringify({ message: (err as Error).message })}\n\n`);
        }
      };

      intervalId = setInterval(() => {
        void tick();
      }, 2000);
      void tick();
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
