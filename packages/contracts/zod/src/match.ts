import { z } from "zod";
import { JOB_ID_REGEX, PROFILE_ID_REGEX } from "./common.js";

export const MatchJobInputSchema = z.object({
  job_id: z.string().regex(JOB_ID_REGEX),
  title: z.string(),
  company: z.string(),
  description: z.string(),
});

export const MatchRequestSchema = z.object({
  schema_version: z.string().default("1.0"),
  profile_id: z.string().regex(PROFILE_ID_REGEX),
  jobs: z.array(MatchJobInputSchema),
});

export const MatchItemSchema = z.object({
  job_id: z.string().regex(JOB_ID_REGEX),
  match_score: z.number().min(0).max(100),
  score_range: z.tuple([z.number().min(0).max(100), z.number().min(0).max(100)]),
  top_matches: z.array(z.string()).default([]),
  top_gaps: z.array(z.string()).default([]) ,
  explanation: z.string(),
});

export const MatchFailedItemSchema = z.object({
  job_id: z.string().regex(JOB_ID_REGEX),
  error: z.string(),
});

export const MatchResultSchema = z.object({
  results: z.array(MatchItemSchema),
  failed: z.array(MatchFailedItemSchema).default([]),
});

export type MatchJobInput = z.infer<typeof MatchJobInputSchema>;
export type MatchRequest = z.infer<typeof MatchRequestSchema>;
export type MatchItem = z.infer<typeof MatchItemSchema>;
export type MatchFailedItem = z.infer<typeof MatchFailedItemSchema>;
export type MatchResult = z.infer<typeof MatchResultSchema>;
