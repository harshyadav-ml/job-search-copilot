/**
 * apps/web/lib/clients/discovery.ts
 *
 * Typed client for Discovery Service (services/discovery).
 */

import {
  Job,
  JobSchema,
  SearchResponse,
  SearchResponseSchema,
  SearchResult,
  SearchResultSchema,
} from "@copilot/contracts";
import { BaseServiceClient, ClientConfig } from "./base";

export class DiscoveryClient extends BaseServiceClient {
  constructor(config?: Partial<ClientConfig>) {
    super({
      baseUrl: config?.baseUrl || process.env.DISCOVERY_URL || process.env.DISCOVERY_SERVICE_URL || "http://127.0.0.1:8001",
      ...config,
    });
  }

  async search(
    query: string,
    options: {
      sources?: string[];
      limit_per_source?: number;
      max_age_days?: number;
      requestId?: string;
    } = {}
  ): Promise<SearchResponse> {
    const requestId = options.requestId || this.generateRequestId();
    const payload = {
      schema_version: "1.0",
      request_id: requestId,
      query,
      sources: options.sources ?? ["naukri", "remoteok", "wellfound"],
      limit_per_source: options.limit_per_source ?? 25,
      max_age_days: options.max_age_days ?? 14,
    };

    return this.request(
      "/v1/searches",
      {
        method: "POST",
        body: payload,
        requestId,
      },
      SearchResponseSchema
    );
  }

  async getSearch(searchId: string, options?: { requestId?: string }): Promise<SearchResult> {
    return this.request(
      `/v1/searches/${searchId}`,
      {
        method: "GET",
        requestId: options?.requestId,
      },
      SearchResultSchema
    );
  }

  async getJob(jobId: string, options?: { requestId?: string }): Promise<Job> {
    return this.request(
      `/v1/jobs/${jobId}`,
      {
        method: "GET",
        requestId: options?.requestId,
      },
      JobSchema
    );
  }

  async enrichJob(
    jobId: string,
    job: { url?: string | null; source?: string | null; description?: string | null },
    options?: { requestId?: string; timeoutMs?: number }
  ): Promise<{
    job_id: string;
    enriched: boolean;
    description?: string;
    tags?: string[];
    company?: string;
    listing_contacts?: Array<{ kind: string; value: string; origin: string }>;
  } | null> {
    return this.request(
      `/v1/jobs/${jobId}/enrich`,
      {
        method: "POST",
        body: {
          url: job.url || "",
          source: job.source || "",
          description: job.description || "",
        },
        maxRetries: 0,
        timeoutMs: options?.timeoutMs ?? 12000,
        requestId: options?.requestId,
      }
    );
  }

  async healthz(): Promise<{ status: string }> {
    return this.request("/healthz", { method: "GET", maxRetries: 0, timeoutMs: 3000 });
  }
}
