import { z } from "zod";
import { DRAFT_ID_REGEX, ErrorDetailSchema, JOB_ID_REGEX } from "./common.js";
import { EvidenceLedgerSchema } from "./ledger.js";

export const RecipientOriginSchema = z.enum([
  "listing_text",
  "user_provided",
  "user_research",
]);

export const RecipientSchema = z.object({
  email: z.string().email(),
  name: z.string().nullable().optional(),
  origin: RecipientOriginSchema,
});

export const SenderSchema = z.object({
  name: z.string(),
  email: z.string().email(),
  portfolio_url: z.string().nullable().optional(),
});

export const ComposeOptionsSchema = z.object({
  mode: z.enum(["llm", "template"]).default("llm"),
  include_portfolio_url: z.boolean().default(false),
  max_words: z.number().int().positive().default(150),
});

export const ComposeJobSchema = z.object({
  job_id: z.string().regex(JOB_ID_REGEX),
  title: z.string(),
  company: z.string(),
  url: z.string(),
  description_excerpt: z.string(),
});

export const ComposeRequestSchema = z.object({
  schema_version: z.string().default("1.0"),
  idempotency_key: z.string().nullable().optional(),
  job: ComposeJobSchema,
  recipient: RecipientSchema,
  sender: SenderSchema,
  evidence_ledger: EvidenceLedgerSchema,
  personalization_note: z.string().nullable().optional(),
  options: ComposeOptionsSchema.default({}),
});

export const ValidationCheckStatusSchema = z.enum(["pass", "fail"]);

export const ValidationChecksSchema = z.object({
  word_limit: ValidationCheckStatusSchema,
  single_cta: ValidationCheckStatusSchema,
  no_placeholder_text: ValidationCheckStatusSchema,
  claims_in_ledger: ValidationCheckStatusSchema,
  no_forbidden_terms: ValidationCheckStatusSchema,
  no_fabricated_relationship: ValidationCheckStatusSchema,
  link_density: ValidationCheckStatusSchema,
});

export const UnsupportedClaimSchema = z.object({
  text: z.string(),
  reason: z.string(),
});

export const ValidationSchema = z.object({
  passed: z.boolean(),
  checks: ValidationChecksSchema,
  unsupported_claims: z.array(UnsupportedClaimSchema).default([]),
});

export const GuardsStatusSchema = z.object({
  optout: z.enum(["clear", "blocked"]),
  duplicate: z.enum(["clear", "duplicate"]),
  session_sends_remaining: z.number().int().nonnegative(),
  daily_sends_remaining: z.number().int().nonnegative(),
  dry_run: z.boolean().default(true),
});

export const DraftSchema = z.object({
  draft_id: z.string().regex(DRAFT_ID_REGEX),
  job_id: z.string().regex(JOB_ID_REGEX),
  subject: z.string(),
  body: z.string(),
  word_count: z.number().int().nonnegative(),
  generation_mode: z.enum(["llm", "template"]),
  fallback_used: z.boolean().default(false),
  validation: ValidationSchema,
  guards: GuardsStatusSchema,
});

export const DispatchActionSchema = z.enum(["send", "draft", "skip"]);

export const DispatchRequestSchema = z.object({
  schema_version: z.string().default("1.0"),
  idempotency_key: z.string().nullable().optional(),
  action: DispatchActionSchema,
  final_subject: z.string(),
  final_body: z.string(),
  user_approved: z.boolean(),
  approved_at: z.string().nullable().optional(),
  dry_run: z.boolean().default(true),
});

export const DispatchStatusSchema = z.enum([
  "dry_run",
  "drafted",
  "sent",
  "skipped",
  "failed",
  "opted_out",
  "skipped_duplicate",
  "skipped_limit",
]);

export const SenderAlignmentSchema = z.object({
  token_email: z.string(),
  from_email: z.string(),
  aligned: z.boolean(),
});

export const DispatchResultSchema = z.object({
  draft_id: z.string().regex(DRAFT_ID_REGEX),
  job_id: z.string().regex(JOB_ID_REGEX),
  status: DispatchStatusSchema,
  provider: z.enum(["gmail_api", "smtp"]).nullable().optional(),
  provider_message_id: z.string().nullable().optional(),
  provider_draft_id: z.string().nullable().optional(),
  dry_run: z.boolean(),
  sender_alignment: SenderAlignmentSchema.nullable().optional(),
  error: ErrorDetailSchema.nullable().optional(),
  timestamp: z.string(),
});

export type RecipientOrigin = z.infer<typeof RecipientOriginSchema>;
export type Recipient = z.infer<typeof RecipientSchema>;
export type Sender = z.infer<typeof SenderSchema>;
export type ComposeOptions = z.infer<typeof ComposeOptionsSchema>;
export type ComposeJob = z.infer<typeof ComposeJobSchema>;
export type ComposeRequest = z.infer<typeof ComposeRequestSchema>;
export type ValidationCheckStatus = z.infer<typeof ValidationCheckStatusSchema>;
export type ValidationChecks = z.infer<typeof ValidationChecksSchema>;
export type UnsupportedClaim = z.infer<typeof UnsupportedClaimSchema>;
export type Validation = z.infer<typeof ValidationSchema>;
export type GuardsStatus = z.infer<typeof GuardsStatusSchema>;
export type Draft = z.infer<typeof DraftSchema>;
export type DispatchAction = z.infer<typeof DispatchActionSchema>;
export type DispatchRequest = z.infer<typeof DispatchRequestSchema>;
export type DispatchStatus = z.infer<typeof DispatchStatusSchema>;
export type SenderAlignment = z.infer<typeof SenderAlignmentSchema>;
export type DispatchResult = z.infer<typeof DispatchResultSchema>;
