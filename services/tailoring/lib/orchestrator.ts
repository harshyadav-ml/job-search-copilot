/**
 * services/tailoring/lib/orchestrator.ts
 *
 * Tailoring Service Orchestrator and State Management.
 * Implements Steps 3.1, 3.2, 3.3, 3.4, 3.5, 3.6 of Phase 3.
 */

import crypto from "crypto";
import path from "path";
import fs from "fs";
import Database from "better-sqlite3";
import {
  type CandidateProfile,
  type Candidate,
  type EventType,
  type ResumeProfile,
  type TailoringRun,
  type TailorRunRequest,
  type TailorRunAccepted,
  type MatchRequest,
  type MatchResult,
  type MatchItem,
  type MatchFailedItem,
  type DecisionsRequest,
  type DecisionsResponse,
  type RewrittenBullet,
  type TailoredExperienceEntry,
  type ResumeGap,
  type MatchScore,
  type JobDescriptionProfile,
  ResumeProfileSchema,
  JobDescriptionProfileSchema,
  MatchScoreSchema,
  GapAnalysisResultSchema,
  RewrittenBulletSchema,
} from "@copilot/contracts";
import { callGroq } from "./groq";
import { getPrisma } from "./db";

type TailoringRunWithProfile = TailoringRun & { resumeProfile?: ResumeProfile };
type PrismaJsonRecord = Record<string, unknown>;
type PrismaJsonList = unknown[];
import { emit } from "./events";
import { checkBulletHeuristics } from "./heuristics";
import { buildEvidenceLedger } from "./evidence";
import { generateServerPdfs } from "./pdf-server";
import {
  RESUME_PARSER_SYSTEM_PROMPT,
  buildResumeParserUserPrompt,
} from "./prompts/resume-parser";
import { z } from "zod";
import {
  JD_EXTRACTION_SYSTEM_PROMPT,
  buildJDExtractionUserPrompt,
} from "./prompts/jd-extraction";
import {
  MATCH_SCORING_SYSTEM_PROMPT,
  buildMatchScoringUserPrompt,
} from "./prompts/match-scoring";
import {
  BULLET_REWRITER_SYSTEM_PROMPT,
  buildBulletRewriterUserPrompt,
} from "./prompts/bullet-rewriter";
import {
  GAP_ANALYSIS_SYSTEM_PROMPT,
  buildGapAnalysisUserPrompt,
} from "./prompts/gap-analysis";
import {
  QUICK_MATCH_SYSTEM_PROMPT,
  buildQuickMatchUserPrompt,
  QuickMatchOutputSchema,
} from "./prompts/quick-match";

// ── In-Memory Fallback Stores ────────────────────────────────────────────────
export class ProfileNotFoundError extends Error {
  constructor(profileId: string) {
    super(`Profile not found: ${profileId}`);
    this.name = "ProfileNotFoundError";
  }
}

export const DEFAULT_CANDIDATE_PROFILE: CandidateProfile = {
  profile_id: "prof_default",
  candidate: {
    name: "Alex Mercer",
    email: "alex.mercer@example.com",
    portfolio_url: "https://alexmercer.dev",
    linkedin_url: "https://linkedin.com/in/alexmercer",
  },
  resume_raw: "Full Stack Software Engineer with experience in Python, TypeScript, React, Next.js, FastAPI, Node.js, and SQL.",
  resume_format: "text",
  resume_profile: {
    contact: {
      name: "Alex Mercer",
      email: "alex.mercer@example.com",
      phone: "+1-555-0199",
      location: "Bangalore",
      linkedin: "https://linkedin.com/in/alexmercer",
      github: "https://github.com/alexmercer",
    },
    summary: "Software Engineer specializing in scalable full-stack web applications and AI/ML integrations.",
    skills: ["Python", "TypeScript", "React", "Next.js", "FastAPI", "Node.js", "PostgreSQL", "Docker", "Git", "PyTorch"],
    experience: [
      {
        company: "TechCorp Labs",
        title: "Software Engineer",
        startDate: "2023-01",
        endDate: "Present",
        bullets: [
          "Developed high-throughput APIs using FastAPI and Node.js serving 1M+ daily requests.",
          "Implemented automated data pipelines and integrated machine learning classifiers in Python.",
          "Architected modern responsive user interfaces using React, Next.js, and Tailwind CSS."
        ]
      }
    ],
    projects: [
      {
        name: "AI Job Pipeline",
        description: "Autonomous job discovery and cold outreach engine",
        bullets: ["Scraped startup roles in real-time and automated tailored resume generation."],
        technologies: ["Next.js", "FastAPI", "Python", "TypeScript"]
      }
    ],
    education: [
      {
        institution: "Institute of Technology",
        degree: "B.Tech",
        field: "Computer Science",
        graduationDate: "2023-05",
        gpa: "3.8"
      }
    ],
    certifications: []
  },
  target_roles: ["software engineer", "machine learning engineer", "full stack developer", "backend engineer"],
  target_locations: ["bangalore", "remote"],
};

const _g = globalThis as typeof globalThis & {
  __tailoringProfiles?: Map<string, CandidateProfile>;
  __tailoringRuns?: Map<string, TailoringRun>;
  __tailoringIdempotency?: Map<string, string>;
  __tailoringMatch?: Map<string, MatchItem>;
};
const _PROFILES_CACHE = (_g.__tailoringProfiles ??= new Map<string, CandidateProfile>());
const _TAILOR_RUNS_CACHE = (_g.__tailoringRuns ??= new Map<string, TailoringRun>());
const _IDEMPOTENCY_MAP = (_g.__tailoringIdempotency ??= new Map<string, string>()); // idempotency_key -> run_id
const _MATCH_CACHE = (_g.__tailoringMatch ??= new Map<string, MatchItem>()); // sha256(profile_id + ":" + jd) -> MatchItem

export function mintProfileId(): string {
  return `prof_${crypto.randomBytes(8).toString("hex")}`;
}

export function mintRunId(): string {
  return `run_${crypto.randomBytes(8).toString("hex")}`;
}

export function mintTaskId(): string {
  return `task_${crypto.randomBytes(8).toString("hex")}`;
}

function sha256(text: string): string {
  return crypto.createHash("sha256").update(text || "", "utf8").digest("hex");
}

function findMonorepoRoot(startDir: string): string {
  let current = path.resolve(startDir);
  for (let i = 0; i < 5; i++) {
    if (
      fs.existsSync(path.join(current, "db", "schema_sqlite.sql")) ||
      fs.existsSync(path.join(current, "db", "migrations"))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(startDir);
}

function getSqliteDbPath(): string {
  const envSqlite = (process.env.SQLITE_DB_PATH || "").trim();
  const envDb = (process.env.DATABASE_URL || "").trim();
  let rawPath = envSqlite;
  if (!rawPath && envDb && !envDb.startsWith("postgres://") && !envDb.startsWith("postgresql://")) {
    rawPath = envDb;
  }
  if (!rawPath) rawPath = "db/dev.db";
  const dbPath = rawPath.replace(/^(sqlite:\/\/\/|file:)/, "");
  if (dbPath === ":memory:" || path.isAbsolute(dbPath)) {
    return dbPath;
  }
  return path.resolve(findMonorepoRoot(process.cwd()), dbPath);
}

const KNOWN_RESUME_SKILLS = [
  "Python", "JavaScript", "TypeScript", "React", "Next.js", "Node.js", "FastAPI", "Django", "Flask",
  "Go", "Rust", "C++", "C", "Java", "PostgreSQL", "MySQL", "MongoDB", "Redis", "SQLite", "SQL",
  "Docker", "Kubernetes", "AWS", "GCP", "Azure", "Git", "GitHub", "Linux", "Jupyter", "Google Colab",
  "PyTorch", "TensorFlow", "Scikit-learn", "NumPy", "Pandas", "Matplotlib", "Seaborn",
  "Machine Learning", "Deep Learning", "Supervised Learning", "Unsupervised Learning",
  "Gaussian Naive Bayes", "Naive Bayes", "Feature Scaling", "ROC-AUC", "Time Series",
  "Classification", "Regression", "Clustering", "Data Analysis", "Data Visualization", "NLP", "LLM",
  "REST", "GraphQL", "CI/CD", "Tailwind CSS", "HTML", "CSS",
];

function extractKnownSkills(text: string): string[] {
  const skills: string[] = [];
  for (const tech of KNOWN_RESUME_SKILLS) {
    const escaped = tech.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(?:^|[^a-zA-Z0-9_])${escaped}(?:$|[^a-zA-Z0-9_])`, "i");
    if (regex.test(text) && !skills.includes(tech)) {
      skills.push(tech);
    }
  }
  return skills;
}

function classifySectionHeader(
  line: string
):
  | "summary"
  | "education"
  | "skills"
  | "experience"
  | "projects"
  | "certifications"
  | "achievements"
  | "positions"
  | null {
  const clean = line.toLowerCase().replace(/[:\-_•*]/g, "").trim();
  if (/^(professional summary|summary|profile|objective|about me|about)$/.test(clean)) return "summary";
  if (/^(education|academic background|academics|qualifications)$/.test(clean)) return "education";
  if (/^(skills|technical skills|core competencies|technologies|tools & technologies)$/.test(clean)) return "skills";
  if (/^(experience|work experience|employment|employment history|internships|professional experience)$/.test(clean)) return "experience";
  if (/^(projects|personal projects|academic projects|key projects|selected projects)$/.test(clean)) return "projects";
  if (/^(certifications|licenses|certificates)$/.test(clean)) return "certifications";
  if (/^(achievements|honors & awards|honors|awards)$/.test(clean)) return "achievements";
  if (/^(positions of responsibility|leadership|extracurriculars|volunteering)$/.test(clean)) return "positions";
  return null;
}

const DATE_RANGE_REGEX = /((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{4}|(?:\d{2}\/)?\d{4})\s*[-–—to]+\s*((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{4}|(?:\d{2}\/)?\d{4}|Present|Current)/i;

export function heuristicParseResume(
  resumeRaw: string,
  candidate: Candidate,
  roles: string[] = [],
  locations: string[] = []
): ResumeProfile {
  const rawLines = (resumeRaw || "")
    .replace(/\uFFFD/g, "-")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const emailMatch = resumeRaw.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  const phoneMatch = resumeRaw.match(/(?:\+?\d{1,3}[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}|\b[6-9]\d{9}\b)/);
  const linkedinMatch = resumeRaw.match(/(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[a-zA-Z0-9_-]+/i);
  const githubMatch = resumeRaw.match(/(?:https?:\/\/)?(?:www\.)?github\.com\/[a-zA-Z0-9_-]+/i);

  const rawNameLine = rawLines[0] ? rawLines[0].split(/[|•·,]/)[0].trim() : "";
  const candNameValid = candidate.name && candidate.name !== "Candidate" && !candidate.name.startsWith("%PDF");
  const headerNameValid =
    rawNameLine &&
    !rawNameLine.includes("@") &&
    !/^https?:/i.test(rawNameLine) &&
    !classifySectionHeader(rawNameLine) &&
    rawNameLine.length < 45;

  let extractedLocation = locations[0] || "";
  if (!extractedLocation) {
    const topBlock = rawLines.slice(0, 6).join(" ");
    const locMatch = topBlock.match(/\b([A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)?,\s*(?:India|USA|US|UK|Canada|[A-Z]{2}))\b/);
    if (locMatch) extractedLocation = locMatch[1];
  }

  const contact = {
    name: candNameValid ? candidate.name : headerNameValid ? rawNameLine : "Candidate",
    email: candidate.email || (emailMatch ? emailMatch[0] : ""),
    phone: phoneMatch ? phoneMatch[0] : "",
    location: extractedLocation,
    linkedin: candidate.linkedin_url || (linkedinMatch ? linkedinMatch[0] : ""),
    github: githubMatch ? githubMatch[0] : "",
  };

  // Partition resume into sections
  const sections: Record<string, string[]> = {
    header: [],
    summary: [],
    education: [],
    skills: [],
    experience: [],
    projects: [],
    certifications: [],
    achievements: [],
    positions: [],
  };
  let currentSection = "header";
  for (const line of rawLines) {
    const sec = classifySectionHeader(line);
    if (sec) {
      currentSection = sec;
      continue;
    }
    sections[currentSection].push(line);
  }

  // Extract optional role headline from header lines after candidate name
  let headline = "";
  for (const hLine of sections.header.slice(1, 4)) {
    const candidateH = hLine.trim();
    if (
      candidateH.length >= 4 &&
      candidateH.length <= 70 &&
      !candidateH.includes("@") &&
      !/\b[6-9]\d{9}\b/.test(candidateH) &&
      !/(linkedin\.com|github\.com|https?:)/i.test(candidateH) &&
      !/,\s*(India|USA|US|UK|Rajasthan|Karnataka)/i.test(candidateH)
    ) {
      headline = candidateH;
      break;
    }
  }

  // Merge wrapped continuation lines inside Skills before splitting
  const mergedSkillLines: string[] = [];
  for (const sLine of sections.skills) {
    if (/^technical skills$/i.test(sLine.replace(/[:\-_]/g, "").trim())) {
      continue;
    }
    const isBulletOrCat = /^[-*•–—]\s*/.test(sLine) || /^[A-Za-z &/]+:\s*/.test(sLine);
    if (isBulletOrCat || mergedSkillLines.length === 0) {
      mergedSkillLines.push(sLine.replace(/^[-*•–—]\s*/, "").trim());
    } else {
      const prevIdx = mergedSkillLines.length - 1;
      const prev = mergedSkillLines[prevIdx];
      // De-hyphenate wrapped terms like "Scikit-\nlearn" -> "Scikit-learn"
      mergedSkillLines[prevIdx] = prev.endsWith("-") ? `${prev}${sLine.trim()}` : `${prev} ${sLine.trim()}`;
    }
  }

  // Preserve ordered skill categories ("Category: item, item")
  const skillCategories: Array<{ category: string; skills: string[] }> = [];
  for (const sLine of mergedSkillLines) {
    const catMatch = sLine.match(/^([A-Za-z0-9 &/+()-]+):\s*(.+)$/);
    if (catMatch) {
      const cat = catMatch[1].trim();
      const vals = catMatch[2]
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);
      if (cat && vals.length > 0 && !/^technical skills$/i.test(cat)) {
        skillCategories.push({ category: cat, skills: vals });
      }
    }
  }

  const cleanJoinedSkillsText = mergedSkillLines.join("\n");
  const skills = extractKnownSkills(cleanJoinedSkillsText + "\n" + resumeRaw.replace(/-\n([a-z])/g, "-$1"));
  for (const sLine of mergedSkillLines) {
    const clean = sLine
      .replace(/^technical skills$/i, "")
      .replace(/^[A-Za-z &/+()-]+:\s*/, "");
    if (!clean) continue;
    for (const part of clean.split(/[,|•·]+/)) {
      const trimmed = part.trim();
      if (
        trimmed.length >= 2 &&
        trimmed.length <= 45 &&
        !trimmed.endsWith("-") &&
        !/^(technical skills|languages|databases|libraries|frameworks|tools)$/i.test(trimmed) &&
        !skills.some((s) => s.toLowerCase() === trimmed.toLowerCase())
      ) {
        skills.push(trimmed);
      }
    }
  }
  // Remove split fragment tokens when full hyphenated or multi-word skill exists
  const normalizedSkills = skills.filter((s, _i, arr) => {
    const low = s.toLowerCase();
    if (low === "learn" && arr.some((o) => o.toLowerCase().includes("scikit-learn"))) return false;
    if (low === "gaussian" && arr.some((o) => o.toLowerCase().includes("gaussian naive bayes"))) return false;
    if (low === "naive" && arr.some((o) => o.toLowerCase().includes("naive bayes"))) return false;
    return true;
  });

  // Parse Summary
  const summary =
    sections.summary.length > 0
      ? sections.summary.join(" ").trim()
      : `Candidate with skills in ${normalizedSkills.slice(0, 5).join(", ") || roles.join(", ") || "software & data engineering"}.`;

  // Parse Education (captures location, multi-line institution, and coursework details)
  const education: ResumeProfile["education"] = [];
  if (sections.education.length > 0) {
    const eduTextLines = sections.education.filter((l) => l.length > 2);
    for (const line of eduTextLines) {
      const dateMatch = line.match(DATE_RANGE_REGEX) || line.match(/\b(19\d{2}|20\d{2})\b/);
      const gradDate = dateMatch ? dateMatch[0].trim() : "";
      const withoutDate = (dateMatch ? line.replace(dateMatch[0], "") : line).trim();

      const isDegreeLine = /\b(bachelor|master|credit-linked|program|certificate|b\.?\s?tech|b\.?\s?e\.?|b\.?\s?s\.?|m\.?\s?tech|m\.?\s?s\.?|ph\.?\s?d|diploma|b\.?\s?sc|m\.?\s?sc)\b/i.test(
        withoutDate
      );
      const isInstitutionLine =
        education.length > 0 &&
        !education[education.length - 1].institution &&
        /(university|college|institute|school|iit|nit|gurukul|academy)/i.test(withoutDate);

      if (isDegreeLine) {
        const cleanedNoTrailComma = withoutDate.replace(/,\s*$/, "").trim();
        let degree = cleanedNoTrailComma;
        let field = "";
        let institution = "";

        const inMatch = cleanedNoTrailComma.match(/^(.+?)\s+in\s+([^,]+)(?:,\s*(.+))?$/i);
        const parenMatch = cleanedNoTrailComma.match(/^(.+?)\s*\(([^)]+)\)\s*,?\s*(.*)$/);
        if (inMatch) {
          degree = inMatch[1].trim();
          field = inMatch[2].trim();
          institution = (inMatch[3] || "").replace(/[()]/g, "").trim();
        } else if (parenMatch) {
          degree = parenMatch[1].trim();
          field = parenMatch[2].trim();
          institution = parenMatch[3].trim();
        } else {
          const parts = cleanedNoTrailComma.split(/[,|–—-]\s+/).map((p) => p.trim()).filter(Boolean);
          if (parts.length >= 2) {
            degree = parts[0];
            institution = parts.slice(1).join(", ");
          }
        }

        education.push({
          institution: institution || "",
          degree,
          field,
          graduationDate: gradDate,
          location: "",
          gpa: "",
          details: "",
          url: "",
        });
      } else if (education.length > 0) {
        const currentEdu = education[education.length - 1];
        if (gradDate && !currentEdu.graduationDate) {
          currentEdu.graduationDate = gradDate;
        }
        if (isInstitutionLine && withoutDate) {
          currentEdu.institution = withoutDate;
        } else if (
          !currentEdu.location &&
          /^[A-Z][a-zA-Z\s]+,\s*[A-Z][a-zA-Z\s]+$/.test(withoutDate) &&
          withoutDate.length < 45
        ) {
          currentEdu.location = withoutDate;
        } else if (withoutDate) {
          const gpaMatch = withoutDate.match(/(?:CGPA|GPA)\s*[:\-]?\s*([0-9.]+(?:\s*\/\s*[0-9.]+)?)/i);
          if (gpaMatch && !currentEdu.gpa) {
            currentEdu.gpa = gpaMatch[1].trim();
          } else {
            currentEdu.details = currentEdu.details
              ? `${currentEdu.details} ${withoutDate}`.trim()
              : withoutDate;
          }
        }
      }
    }
    for (const ed of education) {
      if (!ed.institution) ed.institution = "Educational Institution";
    }
  }

  // Parse Projects (properly merging wrapped bullet & URL continuation lines)
  const projects: ResumeProfile["projects"] = [];
  if (sections.projects.length > 0) {
    let currentProj: {
      name: string;
      description: string;
      dates: string;
      url: string;
      bullets: string[];
      technologies: string[];
    } | null = null;
    let lastWasUrl = false;
    for (const line of sections.projects) {
      const isBullet = /^[-*•–—]\s*/.test(line);
      if (isBullet) {
        const clean = line.replace(/^[-*•–—]\s*/, "").trim();
        if (!currentProj) {
          currentProj = { name: "Project", description: "", dates: "", url: "", bullets: [], technologies: [] };
        }
        if (/^https?:\/\/\S+$/i.test(clean)) {
          currentProj.url = currentProj.url || clean;
          currentProj.description = currentProj.description ? `${currentProj.description} | ${clean}` : clean;
          lastWasUrl = true;
        } else if (clean.length > 5) {
          currentProj.bullets.push(clean);
          lastWasUrl = false;
        }
      } else {
        const dateMatch: RegExpMatchArray | null = line.match(DATE_RANGE_REGEX);
        const lastBullet =
          currentProj && currentProj.bullets.length > 0
            ? currentProj.bullets[currentProj.bullets.length - 1]
            : "";

        // Handle right-aligned date printed standalone mid-block by PDF OCR
        if (dateMatch && line.replace(dateMatch[0], "").trim().length === 0 && currentProj && !currentProj.dates) {
          currentProj.dates = dateMatch[0].trim();
          if (!currentProj.description) currentProj.description = dateMatch[0].trim();
          continue;
        }

        // Append wrapped URL continuation fragment (e.g. "...X\n6G?usp=sharing")
        if (lastWasUrl && currentProj && !dateMatch && /^[A-Za-z0-9_?=&/%.-]{4,40}$/.test(line.trim())) {
          currentProj.url = (currentProj.url || "") + line.trim();
          currentProj.description = currentProj.description + line.trim();
          continue;
        }

        // Check if this non-bullet line continues the previous bullet rather than starting a new project
        const looksLikeContinuation =
          Boolean(currentProj) &&
          !dateMatch &&
          lastBullet.length > 0 &&
          (!/[.!?]$/.test(lastBullet) || /^[a-z0-9(]/.test(line) || /[.,;]$/.test(line) || line.length > 75);

        if (looksLikeContinuation && currentProj) {
          const prev = currentProj.bullets[currentProj.bullets.length - 1];
          currentProj.bullets[currentProj.bullets.length - 1] = prev.endsWith("-")
            ? `${prev}${line.trim()}`
            : `${prev} ${line.trim()}`;
          lastWasUrl = false;
          continue;
        }

        // Otherwise start a new project entry
        if (currentProj && (currentProj.bullets.length > 0 || currentProj.name !== line)) {
          currentProj.technologies = extractKnownSkills(
            `${currentProj.name} ${currentProj.description} ${currentProj.bullets.join(" ")}`
          );
          projects.push(currentProj);
        }
        const titleClean: string = (dateMatch ? line.replace(dateMatch[0], "") : line).trim();
        const extractedDate = dateMatch ? dateMatch[0].trim() : "";
        currentProj = {
          name: titleClean || line,
          description: extractedDate,
          dates: extractedDate,
          url: "",
          bullets: [],
          technologies: [],
        };
        lastWasUrl = false;
      }
    }
    if (currentProj) {
      currentProj.technologies = extractKnownSkills(
        `${currentProj.name} ${currentProj.description} ${currentProj.bullets.join(" ")}`
      );
      projects.push(currentProj);
    }
  }

  // Parse Experience (ONLY if experience section exists, OR no sections matched at all)
  const experience: ResumeProfile["experience"] = [];
  if (sections.experience.length > 0) {
    let currentExp: { company: string; title: string; startDate: string; endDate: string; bullets: string[] } | null = null;
    for (const line of sections.experience) {
      const isBullet = /^[-*•–—]\s*/.test(line);
      if (isBullet) {
        const clean = line.replace(/^[-*•–—]\s*/, "").trim();
        if (!currentExp) {
          currentExp = { company: "Organization", title: roles[0] || "Engineer", startDate: "", endDate: "", bullets: [] };
        }
        if (clean.length > 5) currentExp.bullets.push(clean);
      } else {
        const dateMatch = line.match(DATE_RANGE_REGEX);
        const lastBullet =
          currentExp && currentExp.bullets.length > 0
            ? currentExp.bullets[currentExp.bullets.length - 1]
            : "";
        const looksLikeContinuation =
          Boolean(currentExp) &&
          !dateMatch &&
          lastBullet.length > 0 &&
          (!/[.!?]$/.test(lastBullet) || /^[a-z0-9(]/.test(line) || /[.,;]$/.test(line) || line.length > 75);

        if (looksLikeContinuation && currentExp) {
          const prev = currentExp.bullets[currentExp.bullets.length - 1];
          currentExp.bullets[currentExp.bullets.length - 1] = prev.endsWith("-")
            ? `${prev}${line.trim()}`
            : `${prev} ${line.trim()}`;
          continue;
        }

        if (currentExp && currentExp.bullets.length > 0) {
          experience.push(currentExp);
          currentExp = null;
        }
        const cleanHeader = (dateMatch ? line.replace(dateMatch[0], "") : line).replace(/[|()]/g, " ").trim();
        if (!currentExp) {
          const parts = cleanHeader.split(/\s*[—–\-|@]\s*/).map((p) => p.trim()).filter(Boolean);
          currentExp = {
            company: parts[1] || parts[0] || "Organization",
            title: parts[0] || roles[0] || "Software Engineer",
            startDate: dateMatch ? dateMatch[1] : "",
            endDate: dateMatch ? dateMatch[2] : "",
            bullets: [],
          };
        } else if (dateMatch && !currentExp.startDate) {
          currentExp.startDate = dateMatch[1];
          currentExp.endDate = dateMatch[2];
        } else if (!currentExp.company || currentExp.company === currentExp.title) {
          currentExp.company = cleanHeader;
        }
      }
    }
    if (currentExp && (currentExp.bullets.length > 0 || currentExp.company)) {
      experience.push(currentExp);
    }
  } else if (projects.length === 0) {
    // Fallback for unstructured text resumes (such as test fixtures without section headings)
    const bulletLines: string[] = [];
    for (const line of rawLines) {
      if (/^[-*•–—]\s*/.test(line)) {
        const clean = line.replace(/^[-*•–—]\s*/, "").trim();
        if (clean.length > 15) bulletLines.push(clean);
      }
    }
    if (bulletLines.length > 0) {
      experience.push({
        company: "Experience",
        title: roles[0] || "Software Engineer",
        startDate: "",
        endDate: "",
        bullets: bulletLines,
      });
    } else if (rawLines.length > 0) {
      experience.push({
        company: "Independent Work",
        title: roles[0] || "Candidate",
        startDate: "",
        endDate: "",
        bullets: [resumeRaw.slice(0, 150)],
      });
    }
  }

  const cleanBulletList = (items: string[]) =>
    items.map((l) => l.replace(/^[-*•–—]\s*/, "").trim()).filter(Boolean);

  return {
    contact,
    headline,
    summary,
    skills: normalizedSkills.length > 0 ? normalizedSkills : ["Python", "SQL", "Git"],
    skillCategories,
    experience,
    projects,
    education,
    certifications: cleanBulletList(sections.certifications),
    achievements: cleanBulletList(sections.achievements),
    positionsOfResponsibility: cleanBulletList(sections.positions),
  };
}

// ── Step 3.1: Persistent Candidate Profile ───────────────────────────────────

function mergeGroqAndHeuristicResume(
  groqParsed: ResumeProfile,
  heuristicParsed: ResumeProfile
): ResumeProfile {
  const groqWorkCount = groqParsed.experience?.length ?? 0;
  const groqProjCount = groqParsed.projects?.length ?? 0;
  const heurWorkCount = heuristicParsed.experience?.length ?? 0;
  const heurProjCount = heuristicParsed.projects?.length ?? 0;

  const useHeuristicProjects =
    groqProjCount === 0 && heurProjCount > 0;
  const useHeuristicExperience =
    groqWorkCount === 0 && heurWorkCount > 0 && groqProjCount === 0;

  const mergedProjects = useHeuristicProjects
    ? heuristicParsed.projects
    : (groqParsed.projects || []).map((pr, idx) => {
      const hPr = heuristicParsed.projects?.[idx];
      return {
        ...pr,
        dates: pr.dates || hPr?.dates || "",
        url: pr.url || hPr?.url || "",
        bullets:
          pr.bullets && pr.bullets.length > 0
            ? pr.bullets
            : hPr?.bullets || [],
        technologies:
          pr.technologies && pr.technologies.length > 0
            ? pr.technologies
            : hPr?.technologies || [],
      };
    });

  const mergedEducation =
    (groqParsed.education?.length ?? 0) > 0
      ? (groqParsed.education || []).map((ed, idx) => {
        const hEd = heuristicParsed.education?.[idx];
        return {
          ...ed,
          location: ed.location || hEd?.location || "",
          details: ed.details || hEd?.details || "",
          url: ed.url || hEd?.url || "",
        };
      })
      : heuristicParsed.education;

  return {
    ...groqParsed,
    contact: {
      name: groqParsed.contact?.name || heuristicParsed.contact.name,
      email: groqParsed.contact?.email || heuristicParsed.contact.email,
      phone: groqParsed.contact?.phone || heuristicParsed.contact.phone || "",
      location: groqParsed.contact?.location || heuristicParsed.contact.location || "",
      linkedin: groqParsed.contact?.linkedin || heuristicParsed.contact.linkedin || "",
      github: groqParsed.contact?.github || heuristicParsed.contact.github || "",
    },
    headline: groqParsed.headline || heuristicParsed.headline || "",
    summary: groqParsed.summary?.trim() || heuristicParsed.summary || "",
    skills:
      (groqParsed.skills?.length ?? 0) > 0
        ? Array.from(new Set([...(groqParsed.skills || []), ...(heuristicParsed.skills || [])]))
        : heuristicParsed.skills || [],
    skillCategories:
      groqParsed.skillCategories && groqParsed.skillCategories.length > 0
        ? groqParsed.skillCategories
        : heuristicParsed.skillCategories || [],
    experience: useHeuristicExperience
      ? heuristicParsed.experience
      : groqParsed.experience || [],
    projects: mergedProjects || [],
    education: mergedEducation || [],
    certifications:
      groqParsed.certifications && groqParsed.certifications.length > 0
        ? groqParsed.certifications
        : heuristicParsed.certifications || [],
    achievements:
      groqParsed.achievements && groqParsed.achievements.length > 0
        ? groqParsed.achievements
        : heuristicParsed.achievements || [],
    positionsOfResponsibility:
      groqParsed.positionsOfResponsibility && groqParsed.positionsOfResponsibility.length > 0
        ? groqParsed.positionsOfResponsibility
        : heuristicParsed.positionsOfResponsibility || [],
  };
}

export async function createCandidateProfile(params: {
  profile_id?: string;
  candidate: Candidate;
  resume_raw: string;
  resume_format?: "text" | "pdf" | "json";
  target_roles?: string[];
  target_locations?: string[];
}): Promise<CandidateProfile> {
  const profileId = params.profile_id || mintProfileId();
  const format = params.resume_format || "text";
  const roles = params.target_roles || [];
  const locations = params.target_locations || [];

  let parsedResume: ResumeProfile;
  const heuristicParsed = heuristicParseResume(params.resume_raw, params.candidate, roles, locations);

  try {
    // Attempt Groq LLM parsing, backfilling any sparse/omitted fields from heuristic parser
    const groqParsed = await callGroq(
      RESUME_PARSER_SYSTEM_PROMPT,
      buildResumeParserUserPrompt(params.resume_raw),
      ResumeProfileSchema
    );
    parsedResume = mergeGroqAndHeuristicResume(groqParsed, heuristicParsed);
  } catch (err) {
    console.warn("[orchestrator] Groq parsing failed or not configured; using heuristic fallback:", err);
    parsedResume = heuristicParsed;
  }

  const profile: CandidateProfile = {
    profile_id: profileId,
    candidate: params.candidate,
    resume_raw: params.resume_raw,
    resume_format: format,
    resume_profile: parsedResume,
    target_roles: roles,
    target_locations: locations,
  };

  // Cache in-memory & invalidate stale match/idempotency entries for this profile
  _PROFILES_CACHE.set(profileId, profile);
  for (const key of Array.from(_MATCH_CACHE.keys())) {
    _MATCH_CACHE.delete(key);
  }

  // Persist to SQLite
  let sdb: InstanceType<typeof Database> | null = null;
  try {
    const dbPath = getSqliteDbPath();
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    sdb = new Database(dbPath);
    sdb.prepare(`
      INSERT INTO candidate_profiles (profile_id, candidate, resume_raw, resume_format, resume_profile, target_roles, target_locations, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(profile_id) DO UPDATE SET
        candidate = excluded.candidate,
        resume_raw = excluded.resume_raw,
        resume_format = excluded.resume_format,
        resume_profile = excluded.resume_profile,
        target_roles = excluded.target_roles,
        target_locations = excluded.target_locations,
        updated_at = CURRENT_TIMESTAMP
    `).run(
      profileId,
      JSON.stringify(params.candidate),
      params.resume_raw,
      format,
      JSON.stringify(parsedResume),
      JSON.stringify(roles),
      JSON.stringify(locations)
    );
  } catch (sqliteErr) {
    console.warn(`[orchestrator] Could not persist profile ${profileId} to SQLite:`, sqliteErr);
  } finally {
    try { sdb?.close(); } catch { }
  }

  // Persist to DB if available
  try {
    const prisma = await getPrisma();
    if (prisma?.candidateProfile?.upsert) {
      await prisma.candidateProfile.upsert({
        where: { profileId },
        create: {
          profileId,
          candidate: params.candidate as unknown as PrismaJsonRecord,
          resumeRaw: params.resume_raw,
          resumeFormat: format,
          resumeProfile: parsedResume as unknown as PrismaJsonRecord,
          targetRoles: roles as PrismaJsonList,
          targetLocations: locations as PrismaJsonList,
        },
        update: {
          candidate: params.candidate as unknown as PrismaJsonRecord,
          resumeRaw: params.resume_raw,
          resumeFormat: format,
          resumeProfile: parsedResume as unknown as PrismaJsonRecord,
          targetRoles: roles as PrismaJsonList,
          targetLocations: locations as PrismaJsonList,
        },
      });
    }
  } catch (dbErr) {
    console.warn(`[orchestrator] Could not persist profile ${profileId} to database:`, dbErr);
  }

  return profile;
}

export async function getCandidateProfile(profileId: string): Promise<CandidateProfile | null> {
  const dbUrl = (process.env.DATABASE_URL || "").trim();
  const isPgMode = dbUrl.startsWith("postgres://") || dbUrl.startsWith("postgresql://");

  const readFromSqlite = async (): Promise<CandidateProfile | null> => {
    let sdb: InstanceType<typeof Database> | null = null;
    try {
      const dbPath = getSqliteDbPath();
      if (fs.existsSync(dbPath)) {
        sdb = new Database(dbPath, { readonly: false });
        const row = sdb.prepare(
          "SELECT profile_id, candidate, resume_raw, resume_format, resume_profile, target_roles, target_locations FROM candidate_profiles WHERE profile_id = ?"
        ).get(profileId) as Record<string, string | undefined> | undefined;

        if (row && (!row.resume_raw || row.resume_raw.trim().length < 20)) {
          _PROFILES_CACHE.delete(profileId);
          return null;
        }
        if (row && row.resume_raw && row.resume_raw.trim().length >= 20) {
          let parsedResume: ResumeProfile | null = null;
          if (row.resume_profile) {
            try {
              parsedResume = JSON.parse(row.resume_profile);
            } catch { }
          }

          let candObj: Candidate = { name: "Candidate", email: "candidate@example.com" };
          try { candObj = JSON.parse(row.candidate || "{}"); } catch { }

          const roles: string[] = row.target_roles ? (typeof row.target_roles === "string" ? JSON.parse(row.target_roles) : row.target_roles) : [];
          const locs: string[] = row.target_locations ? (typeof row.target_locations === "string" ? JSON.parse(row.target_locations) : row.target_locations) : [];

          const hasWorkOrProjects =
            parsedResume &&
            ((Array.isArray(parsedResume.experience) && parsedResume.experience.length > 0) ||
              (Array.isArray(parsedResume.projects) && parsedResume.projects.length > 0));

          if (!hasWorkOrProjects) {
            const heuristicParsed = heuristicParseResume(row.resume_raw, candObj, roles, locs);
            try {
              const groqParsed = await callGroq(
                RESUME_PARSER_SYSTEM_PROMPT,
                buildResumeParserUserPrompt(row.resume_raw),
                ResumeProfileSchema
              );
              parsedResume = mergeGroqAndHeuristicResume(groqParsed, heuristicParsed);
            } catch {
              parsedResume = heuristicParsed;
            }

            try {
              sdb.prepare("UPDATE candidate_profiles SET resume_profile = ? WHERE profile_id = ?").run(
                JSON.stringify(parsedResume),
                profileId
              );
            } catch { }
          }

          const profile: CandidateProfile = {
            profile_id: String(row.profile_id || profileId),
            candidate: candObj,
            resume_raw: row.resume_raw,
            resume_format: (row.resume_format as CandidateProfile["resume_format"]) || "text",
            resume_profile: parsedResume ?? undefined,
            target_roles: roles,
            target_locations: locs,
          };
          _PROFILES_CACHE.set(profileId, profile);
          return profile;
        }
      }
    } catch (err) {
      console.warn(`[orchestrator] Error reading candidate_profiles from SQLite:`, err);
    } finally {
      try { sdb?.close(); } catch { }
    }
    return null;
  };

  const readFromPrisma = async (): Promise<CandidateProfile | null> => {
    try {
      const prisma = await getPrisma();
      if (prisma?.candidateProfile?.findUnique) {
        const record = await prisma.candidateProfile.findUnique({
          where: { profileId },
        });
        if (record && (!record.resumeRaw || record.resumeRaw.trim().length < 20)) {
          _PROFILES_CACHE.delete(profileId);
          return null;
        }
        if (record && record.resumeRaw && record.resumeRaw.trim().length >= 20) {
          const candObj = (record.candidate || { name: "Candidate", email: "candidate@example.com" }) as Candidate;
          const roles = (record.targetRoles as string[]) || [];
          const locs = (record.targetLocations as string[]) || [];
          let parsedResume = record.resumeProfile as ResumeProfile | null;
          const hasWorkOrProjects =
            parsedResume &&
            ((Array.isArray(parsedResume.experience) && parsedResume.experience.length > 0) ||
              (Array.isArray(parsedResume.projects) && parsedResume.projects.length > 0));
          if (!hasWorkOrProjects) {
            const heuristicParsed = heuristicParseResume(record.resumeRaw, candObj, roles, locs);
            try {
              const groqParsed = await callGroq(
                RESUME_PARSER_SYSTEM_PROMPT,
                buildResumeParserUserPrompt(record.resumeRaw),
                ResumeProfileSchema
              );
              parsedResume = mergeGroqAndHeuristicResume(groqParsed, heuristicParsed);
            } catch {
              parsedResume = heuristicParsed;
            }
            try {
              await prisma.candidateProfile.update({
                where: { profileId },
                data: { resumeProfile: parsedResume as unknown as PrismaJsonRecord },
              });
            } catch { }
          }
          const profile: CandidateProfile = {
            profile_id: record.profileId,
            candidate: candObj,
            resume_raw: record.resumeRaw,
            resume_format: (record.resumeFormat as "text" | "pdf" | "json") || "text",
            resume_profile: parsedResume ?? undefined,
            target_roles: roles,
            target_locations: locs,
          };
          _PROFILES_CACHE.set(profileId, profile);
          return profile;
        }
      }
    } catch (err) {
      console.warn(`[orchestrator] Error reading profile ${profileId} from database:`, err);
    }
    return null;
  };

  // In PostgreSQL mode, read Postgres FIRST so updates from Gateway are never shadowed by stale SQLite
  if (isPgMode) {
    const pgProf = await readFromPrisma();
    if (pgProf) return pgProf;
    const sqlProf = await readFromSqlite();
    if (sqlProf) return sqlProf;
  } else {
    const sqlProf = await readFromSqlite();
    if (sqlProf) return sqlProf;
    const pgProf = await readFromPrisma();
    if (pgProf) return pgProf;
  }

  // Fallback to in-memory cache (for in-memory test runs)
  if (_PROFILES_CACHE.has(profileId)) {
    return _PROFILES_CACHE.get(profileId)!;
  }

  return null;
}

// ── Step 3.2: Shortlist Pre-Scorer (/v1/match) ────────────────────────────────

export async function matchJobs(request: MatchRequest): Promise<MatchResult> {
  const profile = await getCandidateProfile(request.profile_id);
  if (!profile || !profile.resume_profile) {
    throw new ProfileNotFoundError(request.profile_id);
  }

  const results: MatchItem[] = [];
  const failed: MatchFailedItem[] = [];

  const resumeSummary = profile.resume_profile.summary || "";
  const resumeSkills = profile.resume_profile.skills || [];

  // Process in batches of 5
  const BATCH_SIZE = 5;
  for (let i = 0; i < request.jobs.length; i += BATCH_SIZE) {
    const batch = request.jobs.slice(i, i + BATCH_SIZE);

    for (const job of batch) {
      const cacheKey = sha256(`${request.profile_id}:${job.job_id}:${job.title}:${job.description}`);
      if (_MATCH_CACHE.has(cacheKey)) {
        results.push(_MATCH_CACHE.get(cacheKey)!);
        continue;
      }

      try {
        if (!job.description || job.description.trim() === "") {
          throw new Error("Job description cannot be empty");
        }

        let score = 75;
        let topMatches = ["Core skills alignment", "Relevant technical stack"];
        let topGaps: string[] = [];
        let explanation = "Strong technical match based on candidate profile.";

        try {
          const quickMatch = await callGroq(
            QUICK_MATCH_SYSTEM_PROMPT,
            buildQuickMatchUserPrompt(
              resumeSummary,
              resumeSkills,
              job.title,
              job.company,
              job.description
            ),
            QuickMatchOutputSchema
          );
          score = quickMatch.match_score;
          topMatches = quickMatch.top_matches;
          topGaps = quickMatch.top_gaps;
          explanation = quickMatch.explanation;
        } catch {
          // Heuristic fallback matching for test / offline mode across 1-100% scale
          const jdLower = (job.description || "").toLowerCase();
          const titleLower = (job.title || "").toLowerCase();
          const isMismatchRole =
            titleLower.includes("product manager") ||
            titleLower.includes("program manager") ||
            titleLower.includes("credit risk") ||
            titleLower.includes("sales") ||
            titleLower.includes("designer") ||
            titleLower.includes("recruiter");

          const matchedSkills = resumeSkills.filter((s) => {
            const term = s.trim();
            if (!term) return false;
            if (term.length <= 2) {
              const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
              return new RegExp(`(?:^|[^a-zA-Z0-9])${escaped}(?:$|[^a-zA-Z0-9])`).test(`${job.title} ${job.description}`);
            }
            const low = term.toLowerCase();
            return jdLower.includes(low) || titleLower.includes(low);
          });
          const coverage = matchedSkills.length / Math.max(1, Math.min(5, resumeSkills.length));

          if (isMismatchRole) {
            score = Math.round(15 + coverage * 18);
            topMatches = matchedSkills.slice(0, 2);
            topGaps = ["Role domain fit", "Domain requirements"];
            explanation = `Role diverges from candidate's primary engineering background.`;
          } else {
            const isDirectRole =
              titleLower.includes("engineer") ||
              titleLower.includes("developer") ||
              titleLower.includes("full stack") ||
              titleLower.includes("backend");
            const roleBase = isDirectRole ? 45 : 25;
            score = Math.round(Math.min(96, Math.max(20, roleBase + coverage * 50)));
            topMatches = matchedSkills.slice(0, 3);
            topGaps = coverage < 0.5 ? ["Specific domain requirements"] : [];
            explanation = `Candidate matches ${matchedSkills.length} key skills required for this role.`;
          }
        }

        const scoreRange: [number, number] = [
          Math.max(0, score - 10),
          Math.min(100, score + 10),
        ];

        const item: MatchItem = {
          job_id: job.job_id,
          match_score: score,
          score_range: scoreRange,
          top_matches: topMatches,
          top_gaps: topGaps,
          explanation,
        };

        _MATCH_CACHE.set(cacheKey, item);
        results.push(item);
      } catch (jobErr) {
        console.error(`[match] Failed to match job ${job.job_id}:`, jobErr);
        failed.push({
          job_id: job.job_id,
          error: jobErr instanceof Error ? jobErr.message : "Match scoring failed",
        });
      }

      // 50ms stagger between jobs in batch
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  return { results, failed };
}

function persistRunToSqlite(
  run: TailoringRun,
  job: { job_id: string; title: string; company: string; description?: string }
) {
  let sdb: InstanceType<typeof Database> | null = null;
  try {
    const dbPath = getSqliteDbPath();
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    sdb = new Database(dbPath);

    const activeProfile = _PROFILES_CACHE.get(run.profile_id);
    const activeCandidate = activeProfile?.candidate || { name: "Candidate", email: "" };

    // Ensure candidate_profiles entry exists
    sdb.prepare(`
      INSERT OR IGNORE INTO candidate_profiles (profile_id, candidate, resume_raw, resume_profile)
      VALUES (?, ?, ?, ?)
    `).run(
      run.profile_id,
      JSON.stringify(activeCandidate),
      activeProfile?.resume_raw || "",
      JSON.stringify(activeProfile?.resume_profile || {})
    );

    // Ensure jobs entry exists
    sdb.prepare(`
      INSERT OR IGNORE INTO jobs (job_id, title, company, location, description, url, source)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      job.job_id,
      job.title,
      job.company,
      "Unknown",
      job.description || "",
      "",
      "direct"
    );

    // Upsert tailoring_runs
    sdb.prepare(`
      INSERT INTO tailoring_runs (run_id, job_id, profile_id, status, steps, jd_profile, original_score, tailored_resume, tailored_score, gaps, artifacts, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(run_id) DO UPDATE SET
        status = excluded.status,
        steps = excluded.steps,
        jd_profile = excluded.jd_profile,
        original_score = excluded.original_score,
        tailored_resume = excluded.tailored_resume,
        tailored_score = excluded.tailored_score,
        gaps = excluded.gaps,
        artifacts = excluded.artifacts,
        updated_at = CURRENT_TIMESTAMP
    `).run(
      run.run_id,
      run.job_id,
      run.profile_id,
      run.status,
      JSON.stringify(run.steps || {}),
      JSON.stringify(run.jdProfile || {}),
      JSON.stringify(run.originalScore || {}),
      JSON.stringify(run.tailoredResume || {}),
      JSON.stringify(run.tailoredScore || {}),
      JSON.stringify(run.gaps || []),
      JSON.stringify(run.artifacts || {})
    );
  } catch {
    // Non-fatal
  } finally {
    try { sdb?.close(); } catch { }
  }
}

function loadRunFromSqlite(runId: string): TailoringRun | null {
  let sdb: InstanceType<typeof Database> | null = null;
  try {
    const dbPath = getSqliteDbPath();
    if (!fs.existsSync(dbPath)) return null;

    sdb = new Database(dbPath, { readonly: true });
    const row = sdb.prepare(
      "SELECT run_id, job_id, profile_id, status, steps, jd_profile, original_score, tailored_resume, tailored_score, gaps, artifacts FROM tailoring_runs WHERE run_id = ?"
    ).get(runId) as Record<string, string | null | undefined> | undefined;

    if (!row) return null;

    const safeParse = (val: string | null | undefined) => {
      if (!val) return undefined;
      try {
        const parsed = JSON.parse(val);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && Object.keys(parsed).length === 0) {
          return undefined;
        }
        return parsed ?? undefined;
      } catch {
        return undefined;
      }
    };

    return {
      run_id: String(row.run_id || ""),
      job_id: String(row.job_id || ""),
      profile_id: String(row.profile_id || ""),
      status: row.status as TailoringRun["status"],
      steps: safeParse(row.steps) || {},
      jdProfile: safeParse(row.jd_profile),
      originalScore: safeParse(row.original_score),
      tailoredResume: safeParse(row.tailored_resume),
      tailoredScore: safeParse(row.tailored_score),
      gaps: safeParse(row.gaps) || [],
      artifacts: safeParse(row.artifacts) || { tailored_pdf_url: null, comparison_pdf_url: null },
    };
  } catch {
    return null;
  } finally {
    try { sdb?.close(); } catch { }
  }
}

// ── Step 3.3: Tailoring Run Execution ────────────────────────────────────────

export async function createTailorRun(
  request: TailorRunRequest | { profile_id: string; job: { job_id: string; title: string; company: string; description: string }; idempotency_key?: string }
): Promise<TailorRunAccepted> {
  const { profile_id, job, idempotency_key } = request;

  // Idempotency check
  if (idempotency_key && _IDEMPOTENCY_MAP.has(idempotency_key)) {
    const existingRunId = _IDEMPOTENCY_MAP.get(idempotency_key)!;
    const existingRun = _TAILOR_RUNS_CACHE.get(existingRunId);
    return {
      task_id: mintTaskId(),
      run_id: existingRunId,
      status: existingRun?.status === "running" || existingRun?.status === "queued" ? existingRun.status : "queued",
    };
  }

  const profile = await getCandidateProfile(profile_id);
  if (!profile || !profile.resume_profile) {
    throw new ProfileNotFoundError(profile_id);
  }

  const runId = mintRunId();
  const taskId = mintTaskId();

  if (idempotency_key) {
    _IDEMPOTENCY_MAP.set(idempotency_key, runId);
  }

  const initialRun: TailoringRun = {
    run_id: runId,
    job_id: job.job_id,
    profile_id,
    status: "queued",
    steps: {
      parse_resume: "cached",
      parse_jd: "queued",
      score_original: "queued",
      rewrite_bullets: "queued",
      gap_analysis: "queued",
      score_tailored: "queued",
    },
    gaps: [],
    artifacts: {
      tailored_pdf_url: null,
      comparison_pdf_url: null,
    },
  };

  _TAILOR_RUNS_CACHE.set(runId, initialRun);
  persistRunToSqlite(initialRun, job);

  // Persist run skeleton to DB
  try {
    const prisma = await getPrisma();
    if (prisma?.tailoringRun?.create) {
      // Ensure job exists
      await prisma.job.upsert({
        where: { jobId: job.job_id },
        create: {
          jobId: job.job_id,
          title: job.title,
          company: job.company,
          location: "Unknown",
          description: job.description,
          url: "https://example.com/job/" + job.job_id,
          source: "direct",
        },
        update: {},
      });

      await prisma.tailoringRun.create({
        data: {
          runId,
          jobId: job.job_id,
          profileId: profile_id,
          status: "queued",
          steps: initialRun.steps as unknown as PrismaJsonRecord,
          artifacts: initialRun.artifacts as unknown as PrismaJsonRecord,
        },
      });
    }
  } catch (err) {
    console.warn(`[orchestrator] Could not persist run ${runId} initially:`, err);
  }

  // Emit tailor.started audit event
  try {
    await emit({
      type: "tailor.started" as EventType,
      jobId: job.job_id,
      ref: { run_id: runId },
      payload: { title: job.title, company: job.company },
      profileId: profile_id,
    });
  } catch {
    // Audit failure does not abort run
  }

  // Trigger asynchronous pipeline execution
  executeTailoringPipeline(runId, profile, job).catch((err) => {
    console.error(`[orchestrator] Tailoring pipeline execution failed for run ${runId}:`, err);
  });

  return {
    task_id: taskId,
    run_id: runId,
    status: "queued",
  };
}

export async function executeTailoringPipeline(
  runId: string,
  profile: CandidateProfile,
  job: { job_id: string; title: string; company: string; description: string }
): Promise<TailoringRun> {
  const run = _TAILOR_RUNS_CACHE.get(runId)!;
  run.status = "running";
  if (run.steps) run.steps.parse_jd = "running";
  persistRunToSqlite(run, job);

  const resumeProfile = profile.resume_profile!;
  const resumeSkills = resumeProfile.skills || [];
  (run as TailoringRunWithProfile).resumeProfile = resumeProfile;

  try {
    // ── Step 2: Parse JD ──────────────────────────────────────────────────
    let jdProfile: JobDescriptionProfile;
    try {
      jdProfile = await callGroq(
        JD_EXTRACTION_SYSTEM_PROMPT,
        buildJDExtractionUserPrompt(job.description),
        JobDescriptionProfileSchema
      );
    } catch {
      const extractedJdSkills = extractKnownSkills(`${job.title} ${job.description}`);
      jdProfile = {
        jobTitle: job.title,
        company: job.company,
        requiredSkills: extractedJdSkills.length > 0 ? extractedJdSkills.slice(0, 6) : ["Python", "SQL"],
        preferredSkills: extractedJdSkills.slice(6, 10),
        responsibilities: [`Contribute to ${job.title} projects at ${job.company}`],
        qualifications: [],
        tools: extractedJdSkills.filter((s) => ["Git", "GitHub", "Docker", "Linux", "Jupyter", "Google Colab"].includes(s)),
        keywords: extractedJdSkills,
        seniorityLevel: /\bintern\b/i.test(job.title) ? "intern" : "mid",
        domainSignals: [],
        softSkills: ["communication", "problem solving"],
      };
    }
    jdProfile = {
      ...jdProfile,
      requiredSkills: Array.from(new Set(jdProfile.requiredSkills || [])),
      preferredSkills: Array.from(new Set(jdProfile.preferredSkills || [])),
      tools: Array.from(new Set(jdProfile.tools || [])),
      keywords: Array.from(new Set(jdProfile.keywords || [])),
    };
    run.jdProfile = jdProfile;
    if (run.steps) {
      run.steps.parse_jd = "ok";
      run.steps.score_original = "running";
    }

    // ── Step 3: Score Original ────────────────────────────────────────────
    const normalizeScore = (score: MatchScore): MatchScore => {
      const clamp = (n: number | undefined) => Math.max(0, Math.min(100, Math.round(Number(n) || 0)));
      const overallScore = clamp(score.overallScore);
      const missing = Array.isArray(score.criticalMissingRequirements)
        ? score.criticalMissingRequirements.filter(Boolean)
        : [];
      if (overallScore < 60 && missing.length === 0) {
        missing.push("Additional role-specific experience or required domain signals");
      }
      return {
        overallScore,
        skillCoverageScore: clamp(score.skillCoverageScore),
        responsibilityAlignmentScore: clamp(score.responsibilityAlignmentScore),
        keywordScore: clamp(score.keywordScore),
        seniorityScore: clamp(score.seniorityScore),
        criticalMissingRequirements: missing,
        explanation:
          (score.explanation || "").trim() ||
          "Score computed based on skill, keyword, and seniority alignment.",
      };
    };

    const computeFallbackMatch = (skillsList: string[]): MatchScore => {
      const lowerSet = new Set(skillsList.map((s) => s.toLowerCase()));
      const req = jdProfile.requiredSkills || [];
      const matched = req.filter((r) => lowerSet.has(r.toLowerCase()));
      const missing = req.filter((r) => !lowerSet.has(r.toLowerCase()));
      const ratio = req.length > 0 ? matched.length / req.length : 0.6;
      const skillCov = Math.round(Math.min(95, 45 + ratio * 50));
      const overall = Math.round(Math.min(92, 48 + ratio * 42));
      return normalizeScore({
        overallScore: overall,
        skillCoverageScore: skillCov,
        responsibilityAlignmentScore: Math.max(50, overall - 3),
        keywordScore: Math.max(45, overall - 2),
        seniorityScore: 80,
        criticalMissingRequirements: missing.slice(0, 3),
        explanation:
          matched.length > 0
            ? `Matches ${matched.slice(0, 4).join(", ")} with opportunities to emphasize ${missing.slice(0, 2).join(", ") || "project outcomes"}.`
            : "Foundational engineering skills align with role requirements.",
      });
    };

    // Step 3-5 run concurrently once JD extraction completes to eliminate sequential wait latency
    let originalScore: MatchScore = computeFallbackMatch(resumeSkills);
    if (run.steps) {
      run.steps.score_original = "running";
      run.steps.rewrite_bullets = "running";
      run.steps.gap_analysis = "running";
    }

    const scoreOriginalPromise = (async () => {
      try {
        originalScore = normalizeScore(
          await callGroq(
            MATCH_SCORING_SYSTEM_PROMPT,
            buildMatchScoringUserPrompt(
              resumeProfile as unknown as PrismaJsonRecord,
              jdProfile as unknown as PrismaJsonRecord
            ),
            MatchScoreSchema
          )
        );
      } catch {
        originalScore = computeFallbackMatch(resumeSkills);
      }
      run.originalScore = originalScore;
      if (run.steps) run.steps.score_original = "ok";
    })();

    // ── Step 4: Rewrite Bullets (Experience + Projects) in Parallel (limit 4) ─
    let bulletCounter = 1;
    const tailoredExperience: TailoredExperienceEntry[] = [];

    const runBoundedConcurrency = async <T, R>(
      items: T[],
      limit: number,
      worker: (item: T, index: number) => Promise<R>
    ): Promise<R[]> => {
      const results: R[] = new Array(items.length);
      let nextIdx = 0;
      const runners = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, async () => {
        while (nextIdx < items.length) {
          const i = nextIdx++;
          results[i] = await worker(items[i], i);
        }
      });
      await Promise.all(runners);
      return results;
    };

    // Prioritize verified candidate skills matching the JD first; NEVER inject unverified JD skills
    const jdSignalLower = new Set(
      [
        ...(jdProfile.requiredSkills || []),
        ...(jdProfile.preferredSkills || []),
        ...(jdProfile.tools || []),
        ...(jdProfile.keywords || []),
      ].map((s) => s.toLowerCase())
    );
    const matchedCandidateSkills = resumeSkills.filter((skill) => {
      const sLower = skill.toLowerCase();
      return (
        jdSignalLower.has(sLower) ||
        Array.from(jdSignalLower).some((sig) => sig.includes(sLower) || sLower.includes(sig))
      );
    });
    const remainingCandidateSkills = resumeSkills.filter((s) => !matchedCandidateSkills.includes(s));
    const reorderedSkills = Array.from(new Set([...matchedCandidateSkills, ...remainingCandidateSkills]));

    // Pre-assign deterministic bullet IDs across blocks so all blocks can rewrite concurrently
    const blockPlans: Array<{
      company: string;
      title: string;
      bullets: string[];
      startId: number;
    }> = [];
    for (const exp of resumeProfile.experience || []) {
      const bullets = (exp.bullets || []).map((b) => b.trim()).filter((b) => b.length > 0 && !/^https?:\/\/\S+$/i.test(b));
      if (bullets.length > 0) {
        blockPlans.push({ company: exp.company, title: exp.title, bullets, startId: bulletCounter });
        bulletCounter += bullets.length;
      }
    }
    for (const proj of resumeProfile.projects || []) {
      const bullets = (proj.bullets || []).map((b) => b.trim()).filter((b) => b.length > 0 && !/^https?:\/\/\S+$/i.test(b));
      if (bullets.length > 0) {
        blockPlans.push({ company: proj.name, title: "Project", bullets, startId: bulletCounter });
        bulletCounter += bullets.length;
      }
    }

    const rewriteBlocksPromise = (async () => {
      const rewrittenBlocks = await Promise.all(
        blockPlans.map(async (plan) => {
          const blockBullets = await runBoundedConcurrency(plan.bullets, 4, async (bulletText, idx) => {
            const bulletId = `b_${String(plan.startId + idx).padStart(4, "0")}`;
            const cleanOrig = bulletText.replace(/^[-•*]\s*/, "").trim();

            if (cleanOrig.length < 15 || cleanOrig.split(/\s+/).length < 3) {
              return {
                bullet_id: bulletId,
                original: bulletText,
                tailored: bulletText,
                changeReason: "Original bullet too short to rewrite safely",
                keywordsAddressed: [],
                confidence: "low" as const,
                riskFlag: "original-too-short",
              };
            }

            let rewritten: RewrittenBullet;
            try {
              rewritten = await callGroq(
                BULLET_REWRITER_SYSTEM_PROMPT,
                buildBulletRewriterUserPrompt(
                  cleanOrig,
                  plan.company,
                  plan.title,
                  jdProfile as unknown as PrismaJsonRecord
                ),
                RewrittenBulletSchema
              );
              rewritten.bullet_id = bulletId;
              rewritten.original = bulletText;
            } catch {
              const matchedSkillsInBullet = resumeSkills.filter((s) =>
                cleanOrig.toLowerCase().includes(s.toLowerCase())
              );
              const tailoredBullet = cleanOrig.charAt(0).toUpperCase() + cleanOrig.slice(1);
              rewritten = {
                bullet_id: bulletId,
                original: bulletText,
                tailored: tailoredBullet,
                changeReason: `Preserved verifiable details${matchedSkillsInBullet.length > 0 ? ` highlighting ${matchedSkillsInBullet.join(", ")}` : ""
                  }`,
                keywordsAddressed: matchedSkillsInBullet.slice(0, 3),
                confidence: "high",
                riskFlag: "",
              };
            }

            let finalTailored = (rewritten.tailored || bulletText).trim();
            if (finalTailored.length > 260) {
              const slice = finalTailored.slice(0, 260);
              const lastSentenceEnd = Math.max(
                slice.lastIndexOf(". "),
                slice.lastIndexOf("! "),
                slice.lastIndexOf("? ")
              );
              if (lastSentenceEnd > 100) {
                finalTailored = slice.slice(0, lastSentenceEnd + 1).trim();
              } else {
                const cleaned = cleanOrig.trim();
                finalTailored = cleaned.length <= 260 ? cleaned : slice.trim();
              }
            }
            rewritten.tailored = finalTailored;

            if (rewritten.tailored === cleanOrig || rewritten.tailored === bulletText) {
              rewritten.changeReason = "No changes needed";
              rewritten.riskFlag = "";
            } else {
              const heuristic = checkBulletHeuristics(bulletText, rewritten.tailored, resumeSkills);
              if (!heuristic.valid && heuristic.riskFlag) {
                rewritten.riskFlag = heuristic.riskFlag;
              }
            }

            if (rewritten.riskFlag && rewritten.confidence === "high") {
              rewritten.confidence = "medium";
            }
            return rewritten;
          });
          return { company: plan.company, title: plan.title, bullets: blockBullets };
        })
      );
      for (const blk of rewrittenBlocks) {
        if (blk.bullets.length > 0) tailoredExperience.push(blk);
      }
    })();

    // Generate grounded summary aligned to candidate's actual education, projects, and skills
    let tailoredSummary = "";
    const summaryPromise = (async () => {
      try {
        const SummarySchema = z.object({ tailoredSummary: z.string() });
        const topEdu = resumeProfile.education?.[0];
        const projNames = (resumeProfile.projects || []).map((p) => p.name).join(", ");
        const expRoles = (resumeProfile.experience || []).map((e) => `${e.title} at ${e.company}`).join(", ");
        const summaryResult = await callGroq(
          `You are a truthful technical resume writer. Write a concise 2-3 sentence Professional Summary tailored for "${job.title}" at "${job.company}".
RULES (non-negotiable):
- Ground EVERY claim strictly in the candidate's real background (summary, education, skills, experience/projects).
- If the candidate is a student or has projects instead of work history, frame them accurately as a student/candidate — NEVER invent job titles, years of experience, companies, or unverified tools.
- Return ONLY JSON: { "tailoredSummary": "..." }.`,
          `Candidate Summary: ${resumeProfile.summary}
Education: ${topEdu ? `${topEdu.degree} (${topEdu.field}) at ${topEdu.institution} (${topEdu.graduationDate})` : "None"}
Verified Skills: ${reorderedSkills.slice(0, 14).join(", ")}
Work Experience: ${expRoles || "None (project-focused candidate)"}
Projects: ${projNames || "None"}
Target Role: ${job.title} at ${job.company}`,
          SummarySchema
        );
        tailoredSummary = summaryResult.tailoredSummary.trim();
        if (!tailoredSummary) throw new Error("Empty summary from LLM");
      } catch {
        const topEdu = resumeProfile.education?.[0];
        const topSkillsStr = reorderedSkills.slice(0, 6).join(", ");
        if (topEdu) {
          tailoredSummary = `${topEdu.degree}${topEdu.field ? ` (${topEdu.field})` : ""} candidate at ${topEdu.institution} with hands-on experience in ${topSkillsStr || "technical projects"}. Targeting the ${job.title} role at ${job.company} to apply analytical problem-solving and practical project delivery.`;
        } else {
          tailoredSummary = `${resumeProfile.summary || "Technical candidate"} Skilled in ${topSkillsStr || "core engineering"}, targeting the ${job.title} role at ${job.company}.`;
        }
      }
    })();

    let gaps: ResumeGap[] = [];
    const gapPromise = (async () => {
      try {
        const gapResult = await callGroq(
          GAP_ANALYSIS_SYSTEM_PROMPT,
          buildGapAnalysisUserPrompt(
            resumeProfile as unknown as PrismaJsonRecord,
            jdProfile as unknown as PrismaJsonRecord
          ),
          GapAnalysisResultSchema
        );
        gaps = gapResult.gaps;
      } catch {
        const lowerSkills = new Set(reorderedSkills.map((s) => s.toLowerCase()));
        const missingReq = (jdProfile.requiredSkills || []).filter((s) => !lowerSkills.has(s.toLowerCase()));
        gaps = missingReq.slice(0, 2).map((skill) => ({
          name: skill,
          importance: "medium" as const,
          jdEvidence: `Job description mentions ${skill}`,
          resumeEvidence: "Not explicitly listed in candidate skills",
          suggestedAction: `Mention transferable projects or coursework related to ${skill} if applicable`,
          canSafelyAdd: false,
        }));
      }
    })();

    await Promise.all([scoreOriginalPromise, rewriteBlocksPromise, summaryPromise, gapPromise]);

    run.tailoredResume = {
      tailoredSummary,
      tailoredSkills: reorderedSkills,
      tailoredExperience,
    };
    if (run.steps) {
      run.steps.rewrite_bullets = "ok";
    }
    // Post-process gaps per edge-cases §2.5: cross-check skills, dedupe, verify canSafelyAdd, sort & cap at 8
    const skillLowerSet = new Set(reorderedSkills.map((s) => s.toLowerCase()));
    const seenGapNames = new Set<string>();
    const importanceOrder: Record<string, number> = { high: 0, medium: 1, low: 2 };
    gaps = gaps
      .filter((g) => {
        const gLower = (g.name || "").trim().toLowerCase();
        if (!gLower || seenGapNames.has(gLower)) return false;
        // Drop false positive if exact skill exists on resume
        if (skillLowerSet.has(gLower)) return false;
        seenGapNames.add(gLower);
        return true;
      })
      .map((g) => ({
        ...g,
        canSafelyAdd: Boolean(g.canSafelyAdd && (g.resumeEvidence || "").trim().length > 0),
        suggestedAction:
          (g.suggestedAction || "").trim().length > 20
            ? g.suggestedAction.trim()
            : `Highlight any relevant coursework or hands-on projects demonstrating ${g.name}.`,
      }))
      .sort((a, b) => (importanceOrder[a.importance] ?? 2) - (importanceOrder[b.importance] ?? 2))
      .slice(0, 8);

    run.gaps = gaps;
    if (run.steps) {
      run.steps.gap_analysis = "ok";
      run.steps.score_tailored = "running";
    }

    // ── Step 6: Score Tailored ────────────────────────────────────────────
    let tailoredScore: MatchScore;
    try {
      tailoredScore = normalizeScore(
        await callGroq(
          MATCH_SCORING_SYSTEM_PROMPT,
          buildMatchScoringUserPrompt(
            run.tailoredResume as unknown as PrismaJsonRecord,
            jdProfile as unknown as PrismaJsonRecord
          ),
          MatchScoreSchema
        )
      );
    } catch {
      const base = computeFallbackMatch(reorderedSkills);
      tailoredScore = normalizeScore({
        ...base,
        overallScore: Math.max(originalScore.overallScore, base.overallScore),
        explanation: "Tailored bullet revisions and skill prioritization strengthen alignment with role requirements.",
      });
    }
    run.tailoredScore = tailoredScore;
    if (run.steps) {
      run.steps.score_tailored = "ok";
    }

    // Generate server PDFs so artifacts are ready immediately
    try {
      const artifacts = await generateServerPdfs(
        runId,
        run as unknown as Parameters<typeof generateServerPdfs>[1]
      );
      run.artifacts = artifacts;
    } catch (pdfErr) {
      console.warn(`[orchestrator] Could not generate server PDFs during tailoring for run ${runId}:`, pdfErr);
    }

    run.status = "success";

    // Update in-memory cache and SQLite
    _TAILOR_RUNS_CACHE.set(runId, run);
    persistRunToSqlite(run, job);

    // Persist to DB (upsert parent profile/job/run so prior transient timeouts never cause P2025/P2003)
    try {
      const prisma = await getPrisma();
      await ensureTailoringRunInPg(prisma, run, profile, job);
    } catch (err) {
      console.warn(`[orchestrator] Could not update run ${runId} in database:`, err);
    }

    // Emit tailor.completed audit event
    try {
      await emit({
        type: "tailor.completed" as EventType,
        jobId: job.job_id,
        ref: { run_id: runId },
        payload: {
          original_score: originalScore.overallScore,
          tailored_score: tailoredScore.overallScore,
        },
        profileId: profile.profile_id,
      });
    } catch { }

    return run;
  } catch (pipelineErr) {
    console.error(`[orchestrator] Error during pipeline steps for run ${runId}:`, pipelineErr);
    if (run.steps) {
      for (const key of Object.keys(run.steps) as Array<keyof NonNullable<typeof run.steps>>) {
        if (run.steps[key] === "running" || run.steps[key] === "queued") {
          run.steps[key] = "failed";
        }
      }
    }
    const nextStatus = run.tailoredResume ? "partial" : "failed";
    run.status = nextStatus;
    _TAILOR_RUNS_CACHE.set(runId, run);
    persistRunToSqlite(run, job);
    try {
      const prisma = await getPrisma();
      if (prisma?.tailoringRun?.update) {
        await prisma.tailoringRun.update({
          where: { runId },
          data: { status: nextStatus, steps: run.steps as unknown as PrismaJsonRecord },
        });
      }
    } catch { }
    return run;
  }
}

async function ensureTailoringRunInPg(
  prisma: Awaited<ReturnType<typeof getPrisma>>,
  run: TailoringRun,
  profile?: CandidateProfile | null,
  job?: { job_id: string; title: string; company: string; description?: string }
): Promise<void> {
  if (!prisma?.tailoringRun?.upsert) return;
  const resolvedProfile = profile || (await getCandidateProfile(run.profile_id));
  if (!resolvedProfile) return;

  if (prisma?.candidateProfile?.upsert) {
    await prisma.candidateProfile.upsert({
      where: { profileId: run.profile_id },
      create: {
        profileId: run.profile_id,
        candidate: resolvedProfile.candidate as unknown as PrismaJsonRecord,
        resumeRaw: resolvedProfile.resume_raw,
        resumeFormat: resolvedProfile.resume_format || "text",
        resumeProfile: (resolvedProfile.resume_profile || {}) as unknown as PrismaJsonRecord,
        targetRoles: (resolvedProfile.target_roles || []) as PrismaJsonList,
        targetLocations: (resolvedProfile.target_locations || []) as PrismaJsonList,
      },
      update: {},
    });
  }

  if (prisma?.job?.upsert) {
    await prisma.job.upsert({
      where: { jobId: run.job_id },
      create: {
        jobId: run.job_id,
        title: job?.title || run.jdProfile?.jobTitle || "Role",
        company: job?.company || run.jdProfile?.company || "Company",
        location: "Unknown",
        description: job?.description || "",
        url: "https://example.com/job/" + run.job_id,
        source: "direct",
      },
      update: {},
    });
  }

  await prisma.tailoringRun.upsert({
    where: { runId: run.run_id },
    create: {
      runId: run.run_id,
      jobId: run.job_id,
      profileId: run.profile_id,
      status: run.status,
      steps: (run.steps || {}) as unknown as PrismaJsonRecord,
      jdProfile: (run.jdProfile || undefined) as unknown as PrismaJsonRecord | undefined,
      originalScore: (run.originalScore || undefined) as unknown as PrismaJsonRecord | undefined,
      tailoredResume: (run.tailoredResume || undefined) as unknown as PrismaJsonRecord | undefined,
      tailoredScore: (run.tailoredScore || undefined) as unknown as PrismaJsonRecord | undefined,
      gaps: (run.gaps || []) as unknown as PrismaJsonList,
      artifacts: (run.artifacts || { tailored_pdf_url: null, comparison_pdf_url: null }) as unknown as PrismaJsonRecord,
    },
    update: {
      status: run.status,
      steps: (run.steps || {}) as unknown as PrismaJsonRecord,
      jdProfile: (run.jdProfile || undefined) as unknown as PrismaJsonRecord | undefined,
      originalScore: (run.originalScore || undefined) as unknown as PrismaJsonRecord | undefined,
      tailoredResume: (run.tailoredResume || undefined) as unknown as PrismaJsonRecord | undefined,
      tailoredScore: (run.tailoredScore || undefined) as unknown as PrismaJsonRecord | undefined,
      gaps: (run.gaps || []) as unknown as PrismaJsonList,
      artifacts: (run.artifacts || { tailored_pdf_url: null, comparison_pdf_url: null }) as unknown as PrismaJsonRecord,
    },
  });
}

function nonEmptyObj<T>(val: unknown): T | undefined {
  if (!val || typeof val !== "object" || Array.isArray(val)) return undefined;
  return Object.keys(val as Record<string, unknown>).length > 0 ? (val as T) : undefined;
}

async function hydrateRunResumeProfile(run: TailoringRun): Promise<TailoringRun> {
  const withProfile = run as TailoringRunWithProfile;
  if (!withProfile.resumeProfile && run.profile_id) {
    const profile = await getCandidateProfile(run.profile_id).catch(() => null);
    if (profile?.resume_profile) {
      withProfile.resumeProfile = profile.resume_profile;
    }
  }
  return run;
}

export async function getTailorRun(runId: string): Promise<TailoringRun | null> {
  const cached = _TAILOR_RUNS_CACHE.get(runId);
  if (cached && cached.status !== "queued" && cached.status !== "running") {
    return hydrateRunResumeProfile(cached);
  }

  try {
    const prisma = await getPrisma();
    if (prisma?.tailoringRun?.findUnique) {
      const record = await prisma.tailoringRun.findUnique({
        where: { runId },
      });
      if (record) {
        const run: TailoringRun = {
          run_id: record.runId,
          job_id: record.jobId,
          profile_id: record.profileId,
          status: record.status as TailoringRun["status"],
          steps: (record.steps as TailoringRun["steps"]) ?? undefined,
          jdProfile: nonEmptyObj(record.jdProfile),
          originalScore: nonEmptyObj(record.originalScore),
          tailoredResume: nonEmptyObj(record.tailoredResume),
          tailoredScore: nonEmptyObj(record.tailoredScore),
          gaps: (record.gaps as TailoringRun["gaps"]) || [],
          artifacts: (record.artifacts as TailoringRun["artifacts"]) || { tailored_pdf_url: null, comparison_pdf_url: null },
        };
        if (cached && cached.status === "running" && (run.status === "queued" || run.status === "running")) {
          return hydrateRunResumeProfile(cached);
        }
        const cachedProfile = (cached as TailoringRunWithProfile | undefined)?.resumeProfile;
        if (cachedProfile && !(run as TailoringRunWithProfile).resumeProfile) {
          (run as TailoringRunWithProfile).resumeProfile = cachedProfile;
        }
        await hydrateRunResumeProfile(run);
        _TAILOR_RUNS_CACHE.set(runId, run);
        return run;
      }
    }
  } catch (err) {
    console.warn(`[orchestrator] Error reading run ${runId} from database:`, err);
  }

  // Fallback: read from SQLite (the authoritative local store)
  try {
    const loaded = loadRunFromSqlite(runId);
    if (loaded) {
      if (cached && cached.status === "running" && (loaded.status === "queued" || loaded.status === "running")) {
        return hydrateRunResumeProfile(cached);
      }
      const cachedProfile = (cached as TailoringRunWithProfile | undefined)?.resumeProfile;
      if (cachedProfile && !(loaded as TailoringRunWithProfile).resumeProfile) {
        (loaded as TailoringRunWithProfile).resumeProfile = cachedProfile;
      }
      await hydrateRunResumeProfile(loaded);
      _TAILOR_RUNS_CACHE.set(runId, loaded);
      return loaded;
    }
  } catch (err) {
    console.warn(`[orchestrator] Error reading run ${runId} from SQLite:`, err);
  }

  return cached ? hydrateRunResumeProfile(cached) : null;
}

export type StoredBulletDecision = {
  bullet_id: string;
  action: "accept" | "revert" | "edit";
  final_text?: string | null;
};

function applyDecisionsToTailoredExperience(
  experience: TailoredExperienceEntry[],
  decisions: StoredBulletDecision[]
): TailoredExperienceEntry[] {
  if (!Array.isArray(experience) || experience.length === 0 || decisions.length === 0) {
    return experience;
  }
  const decisionMap = new Map(decisions.map((d) => [d.bullet_id, d]));
  return experience.map((exp) => ({
    ...exp,
    bullets: exp.bullets.map((b) => {
      const dec = decisionMap.get(b.bullet_id);
      if (!dec) return b;
      if (dec.action === "revert") {
        return { ...b, tailored: b.original, confirmed: false, reviewAction: "revert" as const };
      }
      if (dec.action === "edit" && dec.final_text) {
        return { ...b, tailored: dec.final_text, confirmed: true, reviewAction: "edit" as const };
      }
      return { ...b, confirmed: true, reviewAction: "accept" as const };
    }),
  }));
}

export async function getBulletDecisionsForRun(runId: string): Promise<StoredBulletDecision[]> {
  try {
    const prisma = await getPrisma();
    if (prisma?.bulletDecision?.findMany) {
      const rows = await prisma.bulletDecision.findMany({ where: { runId } });
      if (Array.isArray(rows) && rows.length > 0) {
        return rows.map((r: { bulletId: string; action: string; finalText?: string | null }) => ({
          bullet_id: r.bulletId,
          action: (r.action as StoredBulletDecision["action"]) || "accept",
          final_text: r.finalText ?? null,
        }));
      }
    }
  } catch {
    // Fall through to SQLite
  }

  let sdb: InstanceType<typeof Database> | null = null;
  try {
    const dbPath = getSqliteDbPath();
    if (!fs.existsSync(dbPath)) return [];
    sdb = new Database(dbPath, { readonly: true });
    const rows = sdb
      .prepare("SELECT bullet_id, action, final_text FROM bullet_decisions WHERE run_id = ?")
      .all(runId) as Array<{ bullet_id: string; action: string; final_text?: string | null }>;
    return rows.map((r) => ({
      bullet_id: r.bullet_id,
      action: (r.action as StoredBulletDecision["action"]) || "accept",
      final_text: r.final_text ?? null,
    }));
  } catch {
    return [];
  } finally {
    try { sdb?.close(); } catch { }
  }
}

export async function getTailorRunForPdf(runId: string): Promise<TailoringRun | null> {
  const run = await getTailorRun(runId);
  if (!run) return null;
  const decisions = await getBulletDecisionsForRun(runId);
  if (decisions.length > 0 && run.tailoredResume?.tailoredExperience) {
    return {
      ...run,
      tailoredResume: {
        ...run.tailoredResume,
        tailoredExperience: applyDecisionsToTailoredExperience(
          run.tailoredResume.tailoredExperience,
          decisions
        ),
      },
    };
  }
  return run;
}

// ── Step 3.4 & 3.5: Server-Side Review Gate ──────────────────────────────────

export class ReviewGateError extends Error {
  statusCode: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(code: string, message: string, statusCode: number, details?: Record<string, unknown>) {
    super(message);
    this.name = "ReviewGateError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export async function processDecisions(
  runId: string,
  request: DecisionsRequest
): Promise<DecisionsResponse> {
  const run = await getTailorRun(runId);
  if (!run) {
    throw new ReviewGateError("run_not_found", `Tailoring run '${runId}' not found`, 404);
  }

  const profile = await getCandidateProfile(run.profile_id);
  const resumeSkills = profile?.resume_profile?.skills || [];
  const candidateName = profile?.candidate?.name || "Candidate";

  const allBullets = (run.tailoredResume?.tailoredExperience || []).flatMap((e) => e.bullets || []);
  const decisionsByBulletId = new Map(request.decisions.map((d) => [d.bullet_id, d]));
  const acknowledgedFlags = new Set(request.acknowledged_risk_flags || []);

  // 1. Gate: Validate decisions cover every bullet that has a non-empty riskFlag
  const missingBulletIds: string[] = [];
  for (const b of allBullets) {
    if (b.riskFlag && b.riskFlag.trim() !== "") {
      const decision = decisionsByBulletId.get(b.bullet_id);
      if (!decision) {
        missingBulletIds.push(b.bullet_id);
      } else {
        // Accept acknowledgement via bullet_id, full riskFlag string, or each comma-separated flag token
        const fullFlag = b.riskFlag.trim();
        const flags = fullFlag.split(",").map((f) => f.trim()).filter(Boolean);
        const acknowledgedByBulletId = acknowledgedFlags.has(b.bullet_id);
        const acknowledgedByFullFlag = acknowledgedFlags.has(fullFlag);
        const acknowledgedAllParts = flags.length > 0 && flags.every((f) => acknowledgedFlags.has(f));
        if (!acknowledgedByBulletId && !acknowledgedByFullFlag && !acknowledgedAllParts) {
          missingBulletIds.push(b.bullet_id);
        }
      }
    }
  }

  if (missingBulletIds.length > 0) {
    throw new ReviewGateError(
      "review_incomplete",
      `Review incomplete: ${missingBulletIds.length} bullets with risk flags have not been addressed or acknowledged`,
      409,
      { missing_bullet_ids: missingBulletIds }
    );
  }

  // 2. Gate: Re-run heuristics on any final_text supplied via 'edit'
  for (const d of request.decisions) {
    if (d.action === "edit" && d.final_text) {
      const bulletObj = allBullets.find((b) => b.bullet_id === d.bullet_id);
      const origText = bulletObj?.original || "";
      const heuristic = checkBulletHeuristics(origText, d.final_text, resumeSkills);

      if (!heuristic.valid) {
        throw new ReviewGateError(
          "claims_unsupported",
          `User edit for bullet ${d.bullet_id} contains unsupported claims: ${heuristic.reasons.join("; ")}`,
          422,
          {
            bullet_id: d.bullet_id,
            risk_flags: heuristic.riskFlag,
            reasons: heuristic.reasons,
          }
        );
      }
    }
  }

  // 3. Persist bullet decisions (SQLite + Postgres)
  let sdbDec: InstanceType<typeof Database> | null = null;
  try {
    const dbPath = getSqliteDbPath();
    if (fs.existsSync(path.dirname(dbPath))) {
      sdbDec = new Database(dbPath);
      const stmt = sdbDec.prepare(`
        INSERT INTO bullet_decisions (run_id, bullet_id, action, final_text, decided_at)
        VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(run_id, bullet_id) DO UPDATE SET
          action = excluded.action,
          final_text = excluded.final_text,
          decided_at = CURRENT_TIMESTAMP
      `);
      for (const d of request.decisions) {
        stmt.run(runId, d.bullet_id, d.action, d.final_text || null);
      }
    }
  } catch (sqliteDecErr) {
    console.warn(`[orchestrator] Could not persist bullet decisions to SQLite for run ${runId}:`, sqliteDecErr);
  } finally {
    try { sdbDec?.close(); } catch { }
  }

  try {
    const prisma = await getPrisma();
    if (prisma?.bulletDecision?.upsert) {
      await ensureTailoringRunInPg(prisma, run, profile);
      for (const d of request.decisions) {
        await prisma.bulletDecision.upsert({
          where: {
            runId_bulletId: { runId, bulletId: d.bullet_id },
          },
          create: {
            runId,
            bulletId: d.bullet_id,
            action: d.action,
            finalText: d.final_text || null,
          },
          update: {
            action: d.action,
            finalText: d.final_text || null,
          },
        });
      }
    }
  } catch (err) {
    console.warn(`[orchestrator] Could not persist bullet decisions for run ${runId}:`, err);
  }

  // 4. Build Evidence Ledger (Step 3.5) with genuinely verified matched terms
  const verifiedSkillsLower = new Set(resumeSkills.map((s) => s.toLowerCase()));
  const matchedKeywords = (run.jdProfile?.keywords || []).filter((kw) => {
    const kLow = kw.toLowerCase().trim();
    return kLow && (verifiedSkillsLower.has(kLow) || allBullets.some((b) => (b.original || "").toLowerCase().includes(kLow)));
  });
  const topMatchedTerms = matchedKeywords.length > 0
    ? matchedKeywords.slice(0, 3)
    : resumeSkills.slice(0, 3);

  const evidenceLedger = buildEvidenceLedger({
    candidateName,
    resumeSkills,
    tailoredExperience: run.tailoredResume?.tailoredExperience || [],
    decisions: request.decisions,
    gaps: run.gaps || [],
    tailoredScore: run.tailoredScore?.overallScore ?? run.originalScore?.overallScore ?? 0,
    topMatches: topMatchedTerms,
    topGaps: run.gaps?.filter((g) => !g.canSafelyAdd).map((g) => g.name) || [],
  });

  // 5. Generate server-side PDFs (Step 3.6)
  // Apply decisions to run before PDF rendering so reverted bullets render as original
  const finalizedExperience = applyDecisionsToTailoredExperience(
    run.tailoredResume?.tailoredExperience || [],
    request.decisions.map((d) => ({
      bullet_id: d.bullet_id,
      action: d.action,
      final_text: d.final_text ?? null,
    }))
  );

  const resolvedResumeProfile: ResumeProfile =
    (run as TailoringRunWithProfile).resumeProfile ||
    profile?.resume_profile || {
      contact: {
        name: candidateName,
        email: profile?.candidate?.email || "",
        phone: "",
        location: "",
        linkedin: profile?.candidate?.linkedin_url || "",
        github: "",
      },
      summary: run.tailoredResume?.tailoredSummary || "",
      skills: resumeSkills,
      experience: [],
      projects: [],
      education: [],
      certifications: [],
    };

  const finalizedRun: TailoringRun & { resumeProfile: ResumeProfile } = {
    ...run,
    resumeProfile: resolvedResumeProfile,
    tailoredResume: {
      ...(run.tailoredResume || { tailoredSummary: "", tailoredSkills: [], tailoredExperience: [] }),
      tailoredExperience: finalizedExperience,
    },
  };

  const artifacts = await generateServerPdfs(
    runId,
    finalizedRun as unknown as Parameters<typeof generateServerPdfs>[1]
  );
  run.artifacts = artifacts;
  run.tailoredResume = finalizedRun.tailoredResume;
  (run as TailoringRunWithProfile).resumeProfile = resolvedResumeProfile;
  _TAILOR_RUNS_CACHE.set(runId, run);
  persistRunToSqlite(run, {
    job_id: run.job_id,
    title: run.jdProfile?.jobTitle || "Target Role",
    company: run.jdProfile?.company || "Company",
    description: "",
  });

  // 6. Persist Evidence Ledger (SQLite + Postgres)
  let sdbLed: InstanceType<typeof Database> | null = null;
  try {
    const dbPath = getSqliteDbPath();
    if (fs.existsSync(path.dirname(dbPath))) {
      sdbLed = new Database(dbPath);
      sdbLed.prepare(`
        INSERT INTO evidence_ledgers (run_id, job_id, ledger)
        VALUES (?, ?, ?)
        ON CONFLICT(run_id) DO UPDATE SET ledger = excluded.ledger
      `).run(runId, run.job_id, JSON.stringify(evidenceLedger));
    }
  } catch (sqliteErr) {
    console.warn(`[orchestrator] Could not persist evidence ledger to SQLite for run ${runId}:`, sqliteErr);
  } finally {
    try { sdbLed?.close(); } catch { }
  }

  try {
    const prisma = await getPrisma();
    if (prisma?.evidenceLedger?.upsert) {
      await ensureTailoringRunInPg(prisma, run, profile);
      await prisma.evidenceLedger.upsert({
        where: { runId },
        create: {
          runId,
          jobId: run.job_id,
          ledger: evidenceLedger as unknown as PrismaJsonRecord,
        },
        update: {
          ledger: evidenceLedger as unknown as PrismaJsonRecord,
        },
      });
    }
  } catch (err) {
    console.warn(`[orchestrator] Could not persist evidence ledger for run ${runId}:`, err);
  }

  // 7. Emit tailor.review_completed audit event
  try {
    await emit({
      type: "tailor.review_completed" as EventType,
      jobId: run.job_id,
      ref: { run_id: runId },
      payload: {
        approved_claims_count: evidenceLedger.approved_claims.length,
        approved_skills_count: evidenceLedger.approved_skills.length,
        forbidden_claims_count: evidenceLedger.forbidden_claims.length,
      },
      profileId: run.profile_id,
    });
  } catch { }

  return {
    run_id: runId,
    job_id: run.job_id,
    review_status: "complete",
    evidence_ledger: evidenceLedger,
    artifacts,
  };
}
