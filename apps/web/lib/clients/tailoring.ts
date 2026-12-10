/**
 * apps/web/lib/clients/tailoring.ts
 *
 * Typed client for Tailoring Service (services/tailoring).
 */

import {
  CandidateProfile,
  CandidateProfileSchema,
  DecisionsRequest,
  DecisionsResponse,
  DecisionsResponseSchema,
  MatchRequest,
  MatchResult,
  MatchResultSchema,
  TailorRunAccepted,
  TailorRunAcceptedSchema,
  TailorRunRequest,
  TailoringRun,
  TailoringRunSchema,
} from "@copilot/contracts";
import { BaseServiceClient, ClientConfig, ServiceClientError } from "./base";

export class TailoringClient extends BaseServiceClient {
  constructor(config?: Partial<ClientConfig>) {
    super({
      baseUrl: config?.baseUrl || process.env.TAILORING_URL || process.env.TAILORING_SERVICE_URL || "http://127.0.0.1:8002",
      ...config,
    });
  }

  async createProfile(
    data: {
      profile_id?: string;
      candidate: {
        name: string;
        email: string;
        portfolio_url?: string | null;
        linkedin_url?: string | null;
      };
      resume_raw: string;
      resume_format?: "text" | "pdf" | "json";
      target_roles?: string[];
      target_locations?: string[];
    },
    options?: { requestId?: string }
  ): Promise<CandidateProfile> {
    const requestId = options?.requestId || this.generateRequestId();
    return this.request(
      "/v1/profiles",
      {
        method: "POST",
        body: data,
        requestId,
      },
      CandidateProfileSchema
    );
  }

  async getProfile(profileId: string, options?: { requestId?: string }): Promise<CandidateProfile> {
    return this.request(
      `/v1/profiles/${profileId}`,
      {
        method: "GET",
        requestId: options?.requestId,
      },
      CandidateProfileSchema
    );
  }

  async match(
    profileId: string,
    jobs: Array<{ job_id: string; title: string; company: string; description: string }>,
    options?: { requestId?: string }
  ): Promise<MatchResult> {
    const requestId = options?.requestId || this.generateRequestId();
    const payload: MatchRequest = {
      schema_version: "1.0",
      profile_id: profileId,
      jobs,
    };

    return this.request(
      "/v1/match",
      {
        method: "POST",
        body: payload,
        requestId,
      },
      MatchResultSchema
    );
  }

  async createTailorRun(
    payload: {
      profile_id: string;
      job: {
        job_id: string;
        title: string;
        company: string;
        description: string;
      };
      idempotency_key?: string;
    },
    options?: { requestId?: string }
  ): Promise<TailorRunAccepted> {
    const requestId = options?.requestId || this.generateRequestId();
    const body: TailorRunRequest = {
      schema_version: "1.0",
      idempotency_key: payload.idempotency_key,
      profile_id: payload.profile_id,
      job: payload.job,
    };

    return this.request(
      "/v1/tailor-runs",
      {
        method: "POST",
        body,
        requestId,
      },
      TailorRunAcceptedSchema
    );
  }

  async getTailorRun(runId: string, options?: { requestId?: string }): Promise<TailoringRun> {
    return this.request(
      `/v1/tailor-runs/${runId}`,
      {
        method: "GET",
        requestId: options?.requestId,
      },
      TailoringRunSchema
    );
  }

  async submitDecisions(
    runId: string,
    decisions: Array<{
      bullet_id: string;
      action: "accept" | "revert" | "edit";
      final_text?: string | null;
    }>,
    acknowledgedRiskFlags: string[],
    options?: { requestId?: string }
  ): Promise<DecisionsResponse> {
    const requestId = options?.requestId || this.generateRequestId();
    const payload: DecisionsRequest = {
      schema_version: "1.0",
      decisions: decisions.map((d) => ({
        bullet_id: d.bullet_id,
        action: d.action,
        ...(d.final_text ? { final_text: d.final_text } : {}),
      })),
      acknowledged_risk_flags: acknowledgedRiskFlags,
      acknowledged_at: new Date().toISOString(),
    };

    return this.request(
      `/v1/tailor-runs/${runId}/decisions`,
      {
        method: "POST",
        body: payload,
        requestId,
      },
      DecisionsResponseSchema
    );
  }

  async getPdf(runId: string, filename: string): Promise<Buffer> {
    if (process.env.NODE_ENV === "production" && !this.serviceToken) {
      throw new ServiceClientError(
        "SERVICE_TOKEN must be configured in production",
        "config_error",
        500,
        this.generateRequestId(),
        false
      );
    }
    const url = `${this.baseUrl}/v1/tailor-runs/${runId}/files/${filename}`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${this.serviceToken}`,
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch PDF: ${res.status} ${res.statusText}`);
    }
    const arrayBuffer = await res.arrayBuffer();
    return Buffer.from(arrayBuffer);
  }

  async healthz(): Promise<{ status: string }> {
    return this.request<{ status: string }>("/healthz", { method: "GET", maxRetries: 0, timeoutMs: 3000 });
  }
}
