import { z } from "zod";

// ── Identifier Patterns ───────────────────────────────────────────────────────

export const JOB_ID_REGEX = /^job_[a-f0-9]{16}$/;
export const RUN_ID_REGEX = /^run_[a-zA-Z0-9_-]+$/;
export const DRAFT_ID_REGEX = /^drf_[a-zA-Z0-9_-]+$/;
export const PROFILE_ID_REGEX = /^prof_[a-zA-Z0-9_-]+$/;
export const SEARCH_ID_REGEX = /^srch_[a-zA-Z0-9_-]+$/;
export const TASK_ID_REGEX = /^task_[a-zA-Z0-9_-]+$/;
export const BULLET_ID_REGEX = /^b_[0-9]{4,}$/;
export const CLAIM_ID_REGEX = /^c_[0-9]+$/;
export const EVENT_ID_REGEX = /^[a-zA-Z0-9_-]+$/;

// ── Shared Envelopes ──────────────────────────────────────────────────────────

export const EnvelopeSchema = z.object({
  schema_version: z.string().default("1.0"),
  request_id: z.string(),
  idempotency_key: z.string().nullable().optional(),
});

export const ErrorDetailSchema = z.object({
  code: z.string(),
  message: z.string(),
  retryable: z.boolean().default(false),
  details: z.record(z.unknown()).nullable().optional(),
});

export const ErrorEnvelopeSchema = z.object({
  schema_version: z.string().default("1.0"),
  request_id: z.string(),
  error: ErrorDetailSchema,
});

export type Envelope = z.infer<typeof EnvelopeSchema>;
export type ErrorDetail = z.infer<typeof ErrorDetailSchema>;
export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;
