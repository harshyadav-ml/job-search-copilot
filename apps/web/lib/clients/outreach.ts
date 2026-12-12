/**
 * apps/web/lib/clients/outreach.ts
 *
 * Typed client for Outreach Service (The Closer, services/outreach).
 */

import {
  ComposeRequest,
  DispatchRequest,
  DispatchResult,
  DispatchResultSchema,
  Draft,
  DraftSchema,
} from "@copilot/contracts";
import { BaseServiceClient, ClientConfig } from "./base";

export class OutreachClient extends BaseServiceClient {
  constructor(config?: Partial<ClientConfig>) {
    super({
      baseUrl: config?.baseUrl || process.env.OUTREACH_URL || process.env.OUTREACH_SERVICE_URL || "http://127.0.0.1:8003",
      ...config,
    });
  }

  async compose(payload: ComposeRequest, options?: { requestId?: string }): Promise<Draft> {
    const requestId = options?.requestId || this.generateRequestId();
    const body: ComposeRequest = {
      ...payload,
      schema_version: payload.schema_version || "1.0",
    };

    return this.request(
      "/v1/emails/compose",
      {
        method: "POST",
        body,
        requestId,
      },
      DraftSchema
    );
  }

  async dispatch(
    draftId: string,
    payload: {
      action: "send" | "draft" | "skip";
      final_subject?: string;
      final_body?: string;
      user_approved: boolean;
      approved_at?: string;
      idempotency_key?: string;
      dry_run?: boolean;
    },
    options?: { requestId?: string }
  ): Promise<DispatchResult> {
    const requestId = options?.requestId || this.generateRequestId();
    const body: DispatchRequest = {
      schema_version: "1.0",
      idempotency_key: payload.idempotency_key || `disp_${draftId}_${Date.now()}`,
      action: payload.action,
      final_subject: payload.final_subject || "",
      final_body: payload.final_body || "",
      user_approved: payload.user_approved,
      approved_at: payload.approved_at || new Date().toISOString(),
      dry_run: payload.dry_run !== undefined ? payload.dry_run : true,
    };

    return this.request(
      `/v1/emails/${draftId}/dispatch`,
      {
        method: "POST",
        body,
        requestId,
      },
      DispatchResultSchema
    );
  }

  async getOptouts(options?: { requestId?: string }): Promise<Array<{ email: string; reason?: string; added_at?: string }>> {
    return this.request(
      "/v1/optouts",
      {
        method: "GET",
        requestId: options?.requestId,
      }
    );
  }

  async addOptout(
    email: string,
    reason?: string,
    options?: { requestId?: string }
  ): Promise<{ email: string; status: string }> {
    return this.request(
      "/v1/optouts",
      {
        method: "POST",
        body: { email, reason },
        requestId: options?.requestId,
      }
    );
  }

  async healthz(): Promise<{ status: string }> {
    return this.request<{ status: string }>("/healthz", { method: "GET", maxRetries: 0, timeoutMs: 3000 });
  }
}
