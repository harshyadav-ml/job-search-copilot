import { zodToJsonSchema } from "zod-to-json-schema";
import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";

import { EnvelopeSchema, ErrorDetailSchema, ErrorEnvelopeSchema } from "./common.js";
import {
  JobSchema,
  JobTypeSchema,
  ListingContactSchema,
  SearchRequestSchema,
  SearchResponseSchema,
  SearchResultSchema,
  SourceStatusDetailSchema,
  AttributionSchema,
  ParsedQuerySchema,
} from "./job.js";
import {
  CandidateProfileSchema,
  CandidateSchema,
  ContactInfoSchema,
  EducationEntrySchema,
  ExperienceEntrySchema,
  ProjectEntrySchema,
  ResumeProfileSchema,
  SkillCategorySchema,
} from "./profile.js";
import {
  MatchFailedItemSchema,
  MatchItemSchema,
  MatchJobInputSchema,
  MatchRequestSchema,
  MatchResultSchema,
} from "./match.js";
import {
  BulletDecisionActionSchema,
  BulletDecisionSchema,
  ConfidenceLevelSchema,
  DecisionsRequestSchema,
  GapImportanceSchema,
  JobDescriptionProfileSchema,
  MatchScoreSchema,
  ResumeGapSchema,
  RewrittenBulletSchema,
  SeniorityLevelSchema,
  TailorArtifactsSchema,
  TailorRunAcceptedSchema,
  TailorRunRequestSchema,
  TailorStepsSchema,
  TailoringRunSchema,
  TailoringRunStatusSchema,
  TailoredExperienceEntrySchema,
  TailoredResumeSchema,
} from "./tailor.js";
import {
  ApprovedClaimSchema,
  ClaimOriginSchema,
  DecisionsResponseSchema,
  EvidenceLedgerSchema,
  ForbiddenClaimSchema,
  MatchSummarySchema,
} from "./ledger.js";
import {
  ComposeJobSchema,
  ComposeOptionsSchema,
  ComposeRequestSchema,
  DispatchActionSchema,
  DispatchRequestSchema,
  DispatchResultSchema,
  DispatchStatusSchema,
  DraftSchema,
  GuardsStatusSchema,
  RecipientOriginSchema,
  RecipientSchema,
  SenderAlignmentSchema,
  SenderSchema,
  UnsupportedClaimSchema,
  ValidationCheckStatusSchema,
  ValidationChecksSchema,
  ValidationSchema,
} from "./outreach.js";
import { AuditEventRefSchema, AuditEventSchema, EventTypeSchema } from "./event.js";

import { fileURLToPath } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const OUT_DIR = path.resolve(__dirname, "../../jsonschema");

if (!fs.existsSync(OUT_DIR)) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
}

// Master map of all schema definitions to allow cross-schema referencing
const allDefinitions: Record<string, z.ZodTypeAny> = {
  // Common
  Envelope: EnvelopeSchema,
  ErrorDetail: ErrorDetailSchema,
  ErrorEnvelope: ErrorEnvelopeSchema,

  // Job
  JobType: JobTypeSchema,
  ListingContact: ListingContactSchema,
  Job: JobSchema,
  SearchRequest: SearchRequestSchema,
  ParsedQuery: ParsedQuerySchema,
  SearchResponse: SearchResponseSchema,
  SourceStatusDetail: SourceStatusDetailSchema,
  Attribution: AttributionSchema,
  SearchResult: SearchResultSchema,

  // Profile
  Candidate: CandidateSchema,
  ContactInfo: ContactInfoSchema,
  ExperienceEntry: ExperienceEntrySchema,
  ProjectEntry: ProjectEntrySchema,
  EducationEntry: EducationEntrySchema,
  SkillCategory: SkillCategorySchema,
  ResumeProfile: ResumeProfileSchema,
  CandidateProfile: CandidateProfileSchema,

  // Match
  MatchJobInput: MatchJobInputSchema,
  MatchItem: MatchItemSchema,
  MatchFailedItem: MatchFailedItemSchema,
  MatchRequest: MatchRequestSchema,
  MatchResult: MatchResultSchema,

  // Tailor
  SeniorityLevel: SeniorityLevelSchema,
  JobDescriptionProfile: JobDescriptionProfileSchema,
  MatchScore: MatchScoreSchema,
  ConfidenceLevel: ConfidenceLevelSchema,
  RewrittenBullet: RewrittenBulletSchema,
  TailoredExperienceEntry: TailoredExperienceEntrySchema,
  TailoredResume: TailoredResumeSchema,
  GapImportance: GapImportanceSchema,
  ResumeGap: ResumeGapSchema,
  TailorArtifacts: TailorArtifactsSchema,
  TailorSteps: TailorStepsSchema,
  TailoringRunStatus: TailoringRunStatusSchema,
  TailorRunRequest: TailorRunRequestSchema,
  TailorRunAccepted: TailorRunAcceptedSchema,
  TailoringRun: TailoringRunSchema,
  BulletDecisionAction: BulletDecisionActionSchema,
  BulletDecision: BulletDecisionSchema,
  DecisionsRequest: DecisionsRequestSchema,

  // Ledger
  ClaimOrigin: ClaimOriginSchema,
  ApprovedClaim: ApprovedClaimSchema,
  ForbiddenClaim: ForbiddenClaimSchema,
  MatchSummary: MatchSummarySchema,
  EvidenceLedger: EvidenceLedgerSchema,
  DecisionsResponse: DecisionsResponseSchema,

  // Outreach
  RecipientOrigin: RecipientOriginSchema,
  Recipient: RecipientSchema,
  Sender: SenderSchema,
  ComposeOptions: ComposeOptionsSchema,
  ComposeJob: ComposeJobSchema,
  ComposeRequest: ComposeRequestSchema,
  ValidationCheckStatus: ValidationCheckStatusSchema,
  ValidationChecks: ValidationChecksSchema,
  UnsupportedClaim: UnsupportedClaimSchema,
  Validation: ValidationSchema,
  GuardsStatus: GuardsStatusSchema,
  Draft: DraftSchema,
  DispatchAction: DispatchActionSchema,
  DispatchRequest: DispatchRequestSchema,
  DispatchStatus: DispatchStatusSchema,
  SenderAlignment: SenderAlignmentSchema,
  DispatchResult: DispatchResultSchema,

  // Event
  EventType: EventTypeSchema,
  AuditEventRef: AuditEventRefSchema,
  AuditEvent: AuditEventSchema,
};

function writeDomainSchema(fileName: string, title: string, domainKeys: string[]) {
  const domainDefs: Record<string, z.ZodTypeAny> = {};
  for (const key of domainKeys) {
    domainDefs[key] = allDefinitions[key];
  }

  const container = z.object(domainDefs);
  const jsonSchema = zodToJsonSchema(container, {
    name: title,
    definitions: allDefinitions,
    target: "jsonSchema7",
  });

  const filePath = path.join(OUT_DIR, fileName);
  fs.writeFileSync(filePath, JSON.stringify(jsonSchema, null, 2) + "\n", "utf-8");
  console.log(`Generated: ${path.relative(process.cwd(), filePath)}`);
}

// 1. common.json
writeDomainSchema("common.json", "CommonDomain", [
  "Envelope",
  "ErrorDetail",
  "ErrorEnvelope",
]);

// 2. job.json
writeDomainSchema("job.json", "JobDomain", [
  "JobType",
  "ListingContact",
  "Job",
  "SearchRequest",
  "ParsedQuery",
  "SearchResponse",
  "SourceStatusDetail",
  "Attribution",
  "SearchResult",
]);

// 3. profile.json
writeDomainSchema("profile.json", "ProfileDomain", [
  "Candidate",
  "ContactInfo",
  "ExperienceEntry",
  "ProjectEntry",
  "EducationEntry",
  "ResumeProfile",
  "CandidateProfile",
]);

// 4. match.json
writeDomainSchema("match.json", "MatchDomain", [
  "MatchJobInput",
  "MatchItem",
  "MatchFailedItem",
  "MatchRequest",
  "MatchResult",
]);

// 5. tailor.json
writeDomainSchema("tailor.json", "TailorDomain", [
  "SeniorityLevel",
  "JobDescriptionProfile",
  "MatchScore",
  "ConfidenceLevel",
  "RewrittenBullet",
  "TailoredExperienceEntry",
  "TailoredResume",
  "GapImportance",
  "ResumeGap",
  "TailorArtifacts",
  "TailorSteps",
  "TailoringRunStatus",
  "TailorRunRequest",
  "TailorRunAccepted",
  "TailoringRun",
  "BulletDecisionAction",
  "BulletDecision",
  "DecisionsRequest",
]);

// 6. ledger.json
writeDomainSchema("ledger.json", "LedgerDomain", [
  "ClaimOrigin",
  "ApprovedClaim",
  "ForbiddenClaim",
  "MatchSummary",
  "EvidenceLedger",
  "DecisionsResponse",
]);

// 7. outreach.json
writeDomainSchema("outreach.json", "OutreachDomain", [
  "RecipientOrigin",
  "Recipient",
  "Sender",
  "ComposeOptions",
  "ComposeJob",
  "ComposeRequest",
  "ValidationCheckStatus",
  "ValidationChecks",
  "UnsupportedClaim",
  "Validation",
  "GuardsStatus",
  "Draft",
  "DispatchAction",
  "DispatchRequest",
  "DispatchStatus",
  "SenderAlignment",
  "DispatchResult",
]);

// 8. event.json
writeDomainSchema("event.json", "EventDomain", [
  "EventType",
  "AuditEventRef",
  "AuditEvent",
]);

// 9. all.json (unified schema for direct models.py generation)
const allContainer = z.object(allDefinitions);
const allJsonSchema = zodToJsonSchema(allContainer, {
  name: "UnifiedContracts",
  definitions: allDefinitions,
  target: "jsonSchema7",
});
const allPath = path.join(OUT_DIR, "all.json");
fs.writeFileSync(allPath, JSON.stringify(allJsonSchema, null, 2) + "\n", "utf-8");
console.log(`Generated: ${path.relative(process.cwd(), allPath)}`);

console.log("All JSON Schemas exported successfully!");
