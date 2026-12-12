import { z } from "zod";
import { JOB_ID_REGEX } from "./common.js";

export const JobTypeSchema = z.enum([
  "full-time",
  "internship",
  "contract",
  "part-time",
  "unknown",
]);

export const ListingContactSchema = z.object({
  kind: z.enum(["email", "phone", "other"]).default("email"),
  value: z.string(),
  origin: z.literal("listing_text"),
});

export const JobSchema = z.object({
  job_id: z.string().regex(JOB_ID_REGEX),
  search_id: z.string().nullable().optional(),
  title: z.string(),
  company: z.string(),
  location: z.string(),
  description: z.string(),
  description_html_removed: z.boolean().default(true),
  salary: z.string().default("Not specified"),
  url: z.string(),
  apply_url: z.string().nullable().optional(),
  posted_date: z.string().nullable().optional(),
  job_type: JobTypeSchema.default("unknown"),
  tags: z.array(z.string()).default([]),
  source: z.string(),
  also_found_on: z.array(z.string()).default([]),
  scraped_at: z.string(),
  listing_contacts: z.array(ListingContactSchema).default([]),
});

export const SearchRequestSchema = z.object({
  schema_version: z.string().default("1.0"),
  request_id: z.string(),
  query: z.string(),
  sources: z.array(z.string()).default(["naukri", "remoteok", "wellfound"]),
  limit_per_source: z.number().int().positive().default(25),
  max_age_days: z.number().int().positive().default(14),
});

export const ParsedQuerySchema = z.object({
  role: z.string(),
  role_aliases: z.array(z.string()).default([]),
  location: z.string(),
  urls: z.record(z.string()),
});

export const SearchResponseSchema = z.object({
  search_id: z.string(),
  status: z.enum(["queued", "running", "completed", "failed"]),
  parsed_query: ParsedQuerySchema,
});

export const SourceStatusDetailSchema = z.object({
  status: z.enum(["ok", "degraded", "failed"]),
  count: z.number().int().nonnegative(),
  error: z.string().nullable().optional(),
});

export const AttributionSchema = z.object({
  source: z.string(),
  text: z.string(),
  url: z.string(),
});

export const SearchResultSchema = z.object({
  search_id: z.string(),
  status: z.enum(["queued", "running", "completed", "failed"]),
  source_status: z.record(SourceStatusDetailSchema),
  jobs: z.array(JobSchema),
  attribution: z.array(AttributionSchema).default([]),
  export_csv: z.string().nullable().optional(),
  progress_text: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
});

export type JobType = z.infer<typeof JobTypeSchema>;
export type ListingContact = z.infer<typeof ListingContactSchema>;
export type Job = z.infer<typeof JobSchema>;
export type SearchRequest = z.infer<typeof SearchRequestSchema>;
export type ParsedQuery = z.infer<typeof ParsedQuerySchema>;
export type SearchResponse = z.infer<typeof SearchResponseSchema>;
export type SourceStatusDetail = z.infer<typeof SourceStatusDetailSchema>;
export type Attribution = z.infer<typeof AttributionSchema>;
export type SearchResult = z.infer<typeof SearchResultSchema>;
