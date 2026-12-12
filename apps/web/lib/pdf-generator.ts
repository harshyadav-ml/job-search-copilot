/**
 * apps/web/lib/pdf-generator.ts
 *
 * Unified PDF generation adapter for Gateway /api/pipeline/jobs/[id]/pdf.
 * Delegates rendering directly to @copilot/pdf so apps/web and services/tailoring
 * produce identical A4 Source Sans 3 Tailored Resume and Comparison PDFs.
 */

import {
  buildExportFilename,
  renderComparisonPdfBuffer,
  renderTailoredResumePdfBuffer,
  type PdfEducationEntry,
  type GapImportance,
  type PdfResumeGap,
  type PdfSkillCategory,
  type PdfTailoringRun,
  type ReviewAction,
} from "@copilot/pdf";

export { buildExportFilename };

export interface TailoredResumeData {
  candidateName?: string;
  candidateEmail?: string;
  candidatePhone?: string;
  candidateLocation?: string;
  candidateLinkedin?: string;
  candidateGithub?: string;
  headline?: string;
  jobTitle?: string;
  company?: string;
  matchScore?: number;
  summary?: string;
  skills?: string[];
  skillCategories?: PdfSkillCategory[];
  experience?: Array<{
    company: string;
    title: string;
    dates?: string;
    bullets: string[];
  }>;
  projects?: Array<{
    name: string;
    description?: string;
    dates?: string;
    url?: string;
    technologies?: string[];
    bullets: string[];
  }>;
  education?: Array<{
    institution: string;
    degree: string;
    field?: string;
    graduationDate?: string;
    location?: string;
    gpa?: string;
    details?: string;
    url?: string;
  }>;
  certifications?: string[];
  achievements?: string[];
  positionsOfResponsibility?: string[];
}

export interface ComparisonResumeData {
  candidateName?: string;
  createdAt?: string;
  jobTitle?: string;
  company?: string;
  originalScore?: number;
  tailoredScore?: number;
  originalSummary?: string;
  tailoredSummary?: string;
  originalSkills?: string[];
  tailoredSkills?: string[];
  skillCategories?: PdfSkillCategory[];
  requiredSkills?: string[];
  preferredSkills?: string[];
  tools?: string[];
  keywords?: string[];
  criticalMissingRequirements?: string[];
  comparisons?: Array<{
    section?: string;
    original: string;
    tailored: string;
    reason?: string;
    confidence?: "high" | "medium" | "low";
    riskFlag?: string;
    confirmed?: boolean;
    reviewAction?: ReviewAction;
  }>;
  gaps?: Array<{
    name: string;
    importance?: string;
    jdEvidence?: string;
    resumeEvidence?: string;
    suggestedAction?: string;
    canSafelyAdd?: boolean;
  }>;
}

export async function generateTailoredPdfFromRun(run: PdfTailoringRun): Promise<Buffer> {
  return renderTailoredResumePdfBuffer(run);
}

export async function generateComparisonPdfFromRun(run: PdfTailoringRun): Promise<Buffer> {
  return renderComparisonPdfBuffer(run);
}

export async function generateTailoredResumePdf(data: TailoredResumeData): Promise<Buffer> {
  const education: PdfEducationEntry[] = (data.education || []).map((e) => ({
    institution: e.institution,
    degree: e.degree,
    field: e.field || "",
    graduationDate: e.graduationDate || "",
    location: e.location || "",
    gpa: e.gpa || "",
    details: e.details || "",
    url: e.url || "",
  }));

  const experienceList = (data.experience || []).map((exp) => ({
    company: exp.company,
    title: exp.title,
    startDate: exp.dates ? exp.dates.split(/[–—-]/)[0]?.trim() : "",
    endDate: exp.dates ? exp.dates.split(/[–—-]/)[1]?.trim() || "" : "",
    bullets: exp.bullets || [],
  }));

  const tailoredExperience = [
    ...(data.experience || []).map((exp) => ({
      company: exp.company,
      title: exp.title,
      bullets: (exp.bullets || []).map((b) => ({
        original: b,
        tailored: b,
        confirmed: true,
      })),
    })),
    ...(data.projects || []).map((proj) => ({
      company: proj.name,
      title: "Project",
      bullets: (proj.bullets || []).map((b) => ({
        original: b,
        tailored: b,
        confirmed: true,
      })),
    })),
  ];

  const run: PdfTailoringRun = {
    resumeProfile: {
      contact: {
        name: data.candidateName || "Candidate",
        email: data.candidateEmail || "",
        phone: data.candidatePhone || "",
        location: data.candidateLocation || "",
        linkedin: data.candidateLinkedin || "",
        github: data.candidateGithub || "",
      },
      headline: data.headline || data.jobTitle || "",
      summary: data.summary || "",
      skills: data.skills || [],
      skillCategories: data.skillCategories || [],
      experience: experienceList,
      projects: (data.projects || []).map((p) => ({
        name: p.name,
        description: p.description || "",
        dates: p.dates || "",
        url: p.url || "",
        bullets: p.bullets || [],
        technologies: p.technologies || [],
      })),
      education,
      certifications: data.certifications || [],
      achievements: data.achievements || [],
      positionsOfResponsibility: data.positionsOfResponsibility || [],
    },
    jdProfile: {
      jobTitle: data.jobTitle || data.headline || "",
      company: data.company || "",
    },
    tailoredResume: {
      tailoredSummary: data.summary || "",
      tailoredSkills: data.skills || [],
      tailoredExperience,
    },
  };

  return renderTailoredResumePdfBuffer(run);
}

export async function generateComparisonPdf(data: ComparisonResumeData): Promise<Buffer> {
  const gaps: PdfResumeGap[] = (data.gaps || []).map((g) => ({
    name: g.name,
    importance: (g.importance || "medium").toLowerCase() as GapImportance,
    jdEvidence: g.jdEvidence || "",
    resumeEvidence: g.resumeEvidence || "",
    suggestedAction: g.suggestedAction || "",
    canSafelyAdd: Boolean(g.canSafelyAdd),
  }));

  const run: PdfTailoringRun = {
    createdAt: data.createdAt || new Date().toISOString(),
    resumeProfile: {
      contact: { name: data.candidateName || "Candidate", email: "" },
      summary: data.originalSummary || "",
      skills: data.originalSkills || [],
      skillCategories: data.skillCategories || [],
      experience: [],
      projects: [],
      education: [],
    },
    jdProfile: {
      jobTitle: data.jobTitle || "Target Role",
      company: data.company || "Company",
      requiredSkills: data.requiredSkills || [],
      preferredSkills: data.preferredSkills || [],
      tools: data.tools || [],
      keywords: data.keywords || [],
    },
    originalScore: { overallScore: data.originalScore ?? 0 },
    tailoredScore: {
      overallScore: data.tailoredScore ?? data.originalScore ?? 0,
      criticalMissingRequirements: data.criticalMissingRequirements || [],
    },
    tailoredResume: {
      tailoredSummary: data.tailoredSummary || data.originalSummary || "",
      tailoredSkills: data.tailoredSkills || data.originalSkills || [],
      tailoredExperience: (data.comparisons || []).map((c) => ({
        company: c.section || "Experience",
        title: "Bullet",
        bullets: [
          {
            original: c.original,
            tailored: c.tailored,
            changeReason: c.reason || "",
            confidence: c.confidence || "medium",
            riskFlag: c.riskFlag || "",
            confirmed: c.confirmed ?? c.reviewAction !== "revert",
            reviewAction: c.reviewAction,
          },
        ],
      })),
    },
    gaps,
  };

  return renderComparisonPdfBuffer(run);
}
