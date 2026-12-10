/**
 * services/tailoring/lib/schemas.ts
 *
 * Re-exports canonical Zod schemas and inferred types directly from @copilot/contracts
 * so legacy /api/* routes share identical contract validation with /v1/* and apps/web.
 */

export {
  ContactInfoSchema,
  ExperienceEntrySchema,
  ProjectEntrySchema,
  EducationEntrySchema,
  ResumeProfileSchema,
  SeniorityLevelSchema,
  JobDescriptionProfileSchema,
  MatchScoreSchema,
  ConfidenceLevelSchema,
  RewrittenBulletSchema,
  TailoredExperienceEntrySchema,
  TailoredResumeSchema,
  GapImportanceSchema,
  ResumeGapSchema,
  GapAnalysisResultSchema,
  TailoringRunSchema,
  type ContactInfo as ZodContactInfo,
  type ExperienceEntry as ZodExperienceEntry,
  type ProjectEntry as ZodProjectEntry,
  type EducationEntry as ZodEducationEntry,
  type ResumeProfile as ZodResumeProfile,
  type JobDescriptionProfile as ZodJobDescriptionProfile,
  type MatchScore as ZodMatchScore,
  type RewrittenBullet as ZodRewrittenBullet,
  type TailoredResume as ZodTailoredResume,
  type ResumeGap as ZodResumeGap,
  type GapAnalysisResult as ZodGapAnalysisResult,
  type TailoringRun as ZodTailoringRun,
} from "@copilot/contracts";
