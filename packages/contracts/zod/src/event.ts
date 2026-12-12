import { z } from "zod";
import { ErrorDetailSchema, EVENT_ID_REGEX, JOB_ID_REGEX, PROFILE_ID_REGEX } from "./common.js";

export const EventTypeSchema = z.enum([
  "search.completed",
  "job.discovered",
  "job.matched",
  "tailor.started",
  "tailor.completed",
  "tailor.review_completed",
  "email.composed",
  "email.validation_failed",
  "email.drafted",
  "email.sent",
  "email.skipped",
  "email.failed",
  "contact.opted_out",
  "pipeline.run_aborted",
]);

export const AuditEventRefSchema = z.object({
  run_id: z.string().nullable().optional(),
  draft_id: z.string().nullable().optional(),
  search_id: z.string().nullable().optional(),
  task_id: z.string().nullable().optional(),
});

export const AuditEventSchema = z.object({
  event_id: z.string().regex(EVENT_ID_REGEX),
  ts: z.string(),
  job_id: z.string().regex(JOB_ID_REGEX).nullable().optional(),
  profile_id: z.string().regex(PROFILE_ID_REGEX).nullable().optional(),
  service: z.enum(["gateway", "discovery", "tailoring", "outreach"]),
  type: EventTypeSchema,
  ref: AuditEventRefSchema.nullable().optional(),
  actor: z.enum(["user", "system", "worker"]),
  payload: z.record(z.unknown()).default({}),
  error: ErrorDetailSchema.nullable().optional(),
});

export type EventType = z.infer<typeof EventTypeSchema>;
export type AuditEventRef = z.infer<typeof AuditEventRefSchema>;
export type AuditEvent = z.infer<typeof AuditEventSchema>;
