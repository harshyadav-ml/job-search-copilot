import { z } from "zod";
import { CLAIM_ID_REGEX, JOB_ID_REGEX, RUN_ID_REGEX } from "./common.js";
import { TailorArtifactsSchema } from "./tailor.js";

export const ClaimOriginSchema = z.enum([
  "resume_accepted",
  "resume_original",
  "user_edited",
]);

export const ApprovedClaimSchema = z.object({
  claim_id: z.string().regex(CLAIM_ID_REGEX),
  text: z.string(),
  source: z.string(),
  skills: z.array(z.string()).default([]),
  origin: ClaimOriginSchema,
});

export const ForbiddenClaimSchema = z.object({
  term: z.string(),
  reason: z.string(),
});

export const MatchSummarySchema = z.object({
  tailored_score: z.number().min(0).max(100),
  top_matches: z.array(z.string()).default([]),
  top_gaps: z.array(z.string()).default([]),
});

export const EvidenceLedgerSchema = z.object({
  ledger_version: z.string().default("1.0"),
  candidate_name: z.string(),
  approved_claims: z.array(ApprovedClaimSchema),
  approved_skills: z.array(z.string()),
  forbidden_claims: z.array(ForbiddenClaimSchema),
  match_summary: MatchSummarySchema,
});

export const DecisionsResponseSchema = z.object({
  run_id: z.string().regex(RUN_ID_REGEX),
  job_id: z.string().regex(JOB_ID_REGEX),
  review_status: z.enum(["complete", "incomplete"]),
  evidence_ledger: EvidenceLedgerSchema,
  artifacts: TailorArtifactsSchema,
});

export type ClaimOrigin = z.infer<typeof ClaimOriginSchema>;
export type ApprovedClaim = z.infer<typeof ApprovedClaimSchema>;
export type ForbiddenClaim = z.infer<typeof ForbiddenClaimSchema>;
export type MatchSummary = z.infer<typeof MatchSummarySchema>;
export type EvidenceLedger = z.infer<typeof EvidenceLedgerSchema>;
export type DecisionsResponse = z.infer<typeof DecisionsResponseSchema>;
