export type ConfidenceLevel = "high" | "medium" | "low";
export type GapImportance = "high" | "medium" | "low";
export type ReviewAction = "accept" | "revert" | "edit";

export interface PdfContactInfo {
  name: string;
  email: string;
  phone?: string;
  location?: string;
  linkedin?: string;
  github?: string;
}

export interface PdfSkillCategory {
  category: string;
  skills: string[];
}

export interface PdfExperienceEntry {
  company: string;
  title: string;
  startDate?: string;
  endDate?: string;
  bullets: string[];
}

export interface PdfProjectEntry {
  name: string;
  description?: string;
  dates?: string;
  url?: string;
  bullets: string[];
  technologies?: string[];
}

export interface PdfEducationEntry {
  institution: string;
  degree: string;
  field?: string;
  graduationDate?: string;
  location?: string;
  gpa?: string;
  details?: string;
  url?: string;
}

export interface PdfResumeProfile {
  contact: PdfContactInfo;
  headline?: string;
  summary?: string;
  skills?: string[];
  skillCategories?: PdfSkillCategory[];
  experience?: PdfExperienceEntry[];
  projects?: PdfProjectEntry[];
  education?: PdfEducationEntry[];
  certifications?: string[];
  achievements?: string[];
  positionsOfResponsibility?: string[];
}

export interface PdfJobDescriptionProfile {
  jobTitle?: string;
  company?: string;
  requiredSkills?: string[];
  preferredSkills?: string[];
  responsibilities?: string[];
  qualifications?: string[];
  tools?: string[];
  keywords?: string[];
}

export interface PdfMatchScore {
  overallScore?: number;
  criticalMissingRequirements?: string[];
}

export interface PdfRewrittenBullet {
  bullet_id?: string;
  original: string;
  tailored: string;
  final_text?: string | null;
  changeReason?: string;
  keywordsAddressed?: string[];
  confidence?: ConfidenceLevel;
  riskFlag?: string;
  confirmed?: boolean;
  reviewAction?: ReviewAction;
}

export interface PdfTailoredExperienceEntry {
  company: string;
  title: string;
  bullets: PdfRewrittenBullet[];
}

export interface PdfTailoredResume {
  tailoredSummary?: string;
  tailoredSkills?: string[];
  tailoredExperience?: PdfTailoredExperienceEntry[];
}

export interface PdfResumeGap {
  name: string;
  importance?: GapImportance | string;
  jdEvidence?: string;
  resumeEvidence?: string;
  suggestedAction?: string;
  canSafelyAdd?: boolean;
}

export interface PdfTailoringRun {
  id?: string;
  run_id?: string;
  createdAt?: string;
  resumeProfile?: PdfResumeProfile;
  resume_profile?: PdfResumeProfile;
  jdProfile?: PdfJobDescriptionProfile;
  jd_profile?: PdfJobDescriptionProfile;
  originalScore?: PdfMatchScore;
  original_score?: PdfMatchScore;
  tailoredResume?: PdfTailoredResume;
  tailored_resume?: PdfTailoredResume;
  tailoredScore?: PdfMatchScore;
  tailored_score?: PdfMatchScore;
  gaps?: PdfResumeGap[];
}

export interface NormalizedSkillLine {
  category: string;
  items: string[];
}

export interface NormalizedProjectView {
  name: string;
  dates: string;
  technologies: string[];
  link: { label: string; url: string } | null;
  bullets: Array<{ text: string; priorityScore: number }>;
}

export interface NormalizedExperienceView {
  title: string;
  company: string;
  dates: string;
  bullets: string[];
}

export interface NormalizedEducationView {
  degreeLine: string;
  institution: string;
  dates: string;
  location: string;
  gpa: string;
  details: string;
  link: { label: string; url: string } | null;
}

export interface OnePageLayoutParams {
  bodyFontSize: number;
  lineHeight: number;
  dateFontSize: number;
  sectionMarginTop: number;
  ruleMarginBottom: number;
  entryGap: number;
  bulletGap: number;
  summaryText: string;
  experiences: NormalizedExperienceView[];
  projects: NormalizedProjectView[];
  certifications: string[];
  achievements: string[];
  positions: string[];
  fitStepApplied: 0 | 1 | 2 | 3;
}

export interface WordDiffSegment {
  text: string;
  changed: boolean;
}

export interface SummaryClaimWarning {
  term: string;
  reason: string;
}
