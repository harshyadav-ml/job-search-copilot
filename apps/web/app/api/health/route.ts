/**
 * apps/web/app/api/health/route.ts
 *
 * Route: GET /api/health
 * Aggregates health status of Discovery, Tailoring, and Outreach microservices.
 */

import { NextRequest } from "next/server";
import { DiscoveryClient, TailoringClient, OutreachClient } from "@/lib/clients";
import { jsonOk } from "@/lib/api-response";

export async function GET(_req: NextRequest) {
  const discovery = new DiscoveryClient();
  const tailoring = new TailoringClient();
  const outreach = new OutreachClient();

  const [dRes, tRes, oRes] = await Promise.allSettled([
    discovery.healthz(),
    tailoring.healthz(),
    outreach.healthz(),
  ]);

  const services = {
    discovery: dRes.status === "fulfilled" ? "ok" : "degraded",
    tailoring: tRes.status === "fulfilled" ? "ok" : "degraded",
    outreach: oRes.status === "fulfilled" ? "ok" : "degraded",
  };

  const allOk = Object.values(services).every((s) => s === "ok");

  return jsonOk(
    {
      status: allOk ? "ok" : "degraded",
      services,
      timestamp: new Date().toISOString(),
    },
    allOk ? 200 : 200
  );
}
