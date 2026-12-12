import { z } from "zod";
import { BULLET_ID_REGEX, JOB_ID_REGEX, PROFILE_ID_REGEX, RUN_ID_REGEX } from "./common.js";

export const SeniorityLevelSchema = z.enum([
  "intern",
  "junior",
  "mid",
  "senior",
  "lead",
  "principal",
]);

export const JobDescriptionProfileSchema = z.object({
  jobTitle: z.string().default(""),
  company: z.string().default(""),
  requiredSkills: z.array(z.string()).default([]),
  preferredSkills: z.array(z.string()).default([]),
  responsibilities: z.array(z.string()).default([]),
  qualifications: z.array(z.string()).default([]),
  tools: z.array(z.string()).default([]),
  keywords: z.array(z.string()).default([]),
  seniorityLevel: SeniorityLevelSchema.default("mid"),
  domainSignals: z.array(z.string()).default([]),
  softSkills: z.array(z.string()).default([]),
});

export const MatchScoreSchema = z.object({
  overallScore: z.number().min(0).max(100),
  skillCoverageScore: z.number().min(0).max(100),
  responsibilityAlignmentScore: z.number().min(0).max(100),
  keywordScore: z.number().min(0).max(100),
  seniorityScore: z.number().min(0).max(100),
  criticalMissingRequirements: z.array(z.string()).default([]),
  explanation: z.string().default(""),
});

export const BulletDecisionActionSchema = z.enum(["accept", "revert", "edit"]);

export const ConfidenceLevelSchema = z.enum(["high", "medium", "low"]);

export const RewrittenBulletSchema = z.object({
  bullet_id: z.string().regex(BULLET_ID_REGEX).optional().default("b_0000"),
  original: z.string().default(""),
  tailored: z.string().default(""),
  changeReason: z.string().default(""),
  keywordsAddressed: z.array(z.string()).default([]),
  confidence: ConfidenceLevelSchema.default("medium"),
  riskFlag: z.string().default(""),
  confirmed: z.boolean().optional(),
  reviewAction: BulletDecisionActionSchema.optional(),
});

export const TailoredExperienceEntrySchema = z.object({
  company: z.string().default(""),
  title: z.string().default(""),
  bullets: z.array(RewrittenBulletSchema).default([]),
});

export const TailoredResumeSchema = z.object({
  tailoredSummary: z.string(),
  tailoredSkills: z.array(z.string()).default([]),
  tailoredExperience: z.array(TailoredExperienceEntrySchema).default([]),
});

export const GapImportanceSchema = z.enum(["high", "medium", "low"]);

export const ResumeGapSchema = z.object({
  name: z.string(),
  importance: GapImportanceSchema,
  jdEvidence: z.string(),
  resumeEvidence: z.string().default(""),
  suggestedAction: z.string(),
  canSafelyAdd: z.boolean(),
});

export const GapAnalysisResultSchema = z.object({
  gaps: z.array(ResumeGapSchema).default([]),
});

export const TailorArtifactsSchema = z.object({
  tailored_pdf_url: z.string().nullable().optional(),
  comparison_pdf_url: z.string().nullable().optional(),
});

export const TailorStepsSchema = z.object({
  parse_resume: z.string().default("cached"),
  parse_jd: z.string().default("ok"),
  score_original: z.string().default("ok"),
  rewrite_bullets: z.string().default("ok"),
  gap_analysis: z.string().default("ok"),
  score_tailored: z.string().default("ok"),
});

export const TailoringRunStatusSchema = z.enum([
  "queued",
  "running",
  "success",
  "partial",
  "failed",
]);

export const TailorRunRequestSchema = z.object({
  schema_version: z.string().default("1.0"),
  idempotency_key: z.string().optional(),
  profile_id: z.string().regex(PROFILE_ID_REGEX),
  job: z.object({
    job_id: z.string().regex(JOB_ID_REGEX),
    title: z.string(),
    company: z.string(),
    description: z.string(),
  }),
});

export const TailorRunAcceptedSchema = z.object({
  task_id: z.string(),
  run_id: z.string().regex(RUN_ID_REGEX),
  status: z.enum(["queued", "running"]),
});

export const TailoringRunSchema = z.object({
  run_id: z.string().regex(RUN_ID_REGEX),
  job_id: z.string().regex(JOB_ID_REGEX),
  profile_id: z.string().regex(PROFILE_ID_REGEX),
  status: TailoringRunStatusSchema,
  steps: TailorStepsSchema.nullable().optional(),
  jdProfile: JobDescriptionProfileSchema.nullable().optional(),
  originalScore: MatchScoreSchema.nullable().optional(),
  tailoredResume: TailoredResumeSchema.nullable().optional(),
  tailoredScore: MatchScoreSchema.nullable().optional(),
  gaps: z.array(ResumeGapSchema).default([]),
  artifacts: TailorArtifactsSchema.default({
    tailored_pdf_url: null,
    comparison_pdf_url: null,
  }),
});

export const BulletDecisionSchema = z.object({
  bullet_id: z.string().regex(BULLET_ID_REGEX),
  action: BulletDecisionActionSchema,
  final_text: z.string().nullable().optional(),
});

export const DecisionsRequestSchema = z.object({
  schema_version: z.string().default("1.0"),
  decisions: z.array(BulletDecisionSchema),
  acknowledged_risk_flags: z.array(z.string()).default([]),
  acknowledged_at: z.string().optional(),
});

export type SeniorityLevel = z.infer<typeof SeniorityLevelSchema>;
export type JobDescriptionProfile = z.infer<typeof JobDescriptionProfileSchema>;
export type MatchScore = z.infer<typeof MatchScoreSchema>;
export type ConfidenceLevel = z.infer<typeof ConfidenceLevelSchema>;
export type RewrittenBullet = z.infer<typeof RewrittenBulletSchema>;
export type TailoredExperienceEntry = z.infer<typeof TailoredExperienceEntrySchema>;
export type TailoredResume = z.infer<typeof TailoredResumeSchema>;
export type GapImportance = z.infer<typeof GapImportanceSchema>;
export type ResumeGap = z.infer<typeof ResumeGapSchema>;
export type GapAnalysisResult = z.infer<typeof GapAnalysisResultSchema>;
export type TailorArtifacts = z.infer<typeof TailorArtifactsSchema>;
export type TailorSteps = z.infer<typeof TailorStepsSchema>;
export type TailoringRunStatus = z.infer<typeof TailoringRunStatusSchema>;
export type TailorRunRequest = z.infer<typeof TailorRunRequestSchema>;
export type TailorRunAccepted = z.infer<typeof TailorRunAcceptedSchema>;
export type TailoringRun = z.infer<typeof TailoringRunSchema>;
export type BulletDecisionAction = z.infer<typeof BulletDecisionActionSchema>;
export type BulletDecision = z.infer<typeof BulletDecisionSchema>;
export type DecisionsRequest = z.infer<typeof DecisionsRequestSchema>;
