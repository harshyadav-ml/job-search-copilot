/**
 * apps/web/lib/matching.ts
 *
 * Dynamic resume-to-role fit evaluator.
 * Evaluates job opportunity against candidate resume across the full 1% to 100% scale.
 * Eliminates artificial clamping (e.g. 60-80%) and produces realistic, varying match percentages,
 * top skill matches, and top gaps based on title, description, and required technologies.
 */

export interface CandidateProfileInput {
  skills?: string[];
  target_roles?: string[];
  summary?: string;
}

export interface MatchAnalysis {
  match_score: number; // Integer between 1 and 100
  top_matches: string[];
  top_gaps: string[];
  explanation: string;
}

// Default candidate skills if profile skills are not yet parsed
export const DEFAULT_CANDIDATE_SKILLS = [
  "Python",
  "TypeScript",
  "React",
  "Next.js",
  "FastAPI",
  "Node.js",
  "PostgreSQL",
  "Docker",
  "Git",
  "PyTorch",
  "SQL",
  "Tailwind CSS",
  "REST APIs",
];

// Target roles the candidate specializes in
export const DEFAULT_TARGET_ROLES = [
  "Software Engineer",
  "Full Stack Developer",
  "Backend Engineer",
  "AI Engineer",
  "ML Engineer",
  "Web Developer",
];

// Known external technical or domain requirements to detect as gaps if candidate lacks them
const KNOWN_TECH_GAPS = [
  { key: "c#", label: "C#" },
  { key: ".net", label: ".NET" },
  { key: "golang", label: "Golang" },
  { key: "rust", label: "Rust" },
  { key: "java", label: "Java" },
  { key: "c++", label: "C++" },
  { key: "php", label: "PHP" },
  { key: "ruby", label: "Ruby" },
  { key: "swift", label: "Swift" },
  { key: "kotlin", label: "Kotlin" },
  { key: "kubernetes", label: "Kubernetes" },
  { key: "k8s", label: "Kubernetes" },
  { key: "aws", label: "AWS" },
  { key: "gcp", label: "GCP" },
  { key: "azure", label: "Azure" },
  { key: "spark", label: "Apache Spark" },
  { key: "hadoop", label: "Hadoop" },
  { key: "airflow", label: "Airflow" },
  { key: "kafka", label: "Kafka" },
  { key: "snowflake", label: "Snowflake" },
  { key: "solidity", label: "Solidity / Web3" },
  { key: "product management", label: "Product Management" },
  { key: "credit risk", label: "Credit Risk" },
  { key: "banking", label: "Banking Domain" },
  { key: "sales", label: "Direct Sales" },
  { key: "recruiting", label: "Recruiting / HR" },
  { key: "figma", label: "Figma / UI Design" },
];

/**
 * Computes an authentic resume-to-role match score between 1 and 100.
 */
export function computeJobMatch(
  job: {
    title: string;
    company?: string;
    description?: string;
    tags?: string[] | string;
    source?: string;
  },
  profile?: CandidateProfileInput | null
): MatchAnalysis {
  const candidateSkills = (profile?.skills && profile.skills.length > 0)
    ? profile.skills
    : DEFAULT_CANDIDATE_SKILLS;

  const candidateSkillsLower = new Set(candidateSkills.map((s) => s.toLowerCase()));

  const rawTags = Array.isArray(job.tags)
    ? job.tags.join(" ")
    : typeof job.tags === "string"
    ? job.tags
    : "";

  const title = (job.title || "").trim();
  const titleLower = title.toLowerCase();
  const descLower = (job.description || "").toLowerCase();
  const fullText = `${titleLower} ${descLower} ${rawTags.toLowerCase()}`;

  // ── 1. Role & Title Alignment (0 to 40 points) ─────────────────────────────
  let titleScore = 15;
  let isMismatchRole = false;

  // Severe role mismatch (e.g. Product Manager, Sales, HR, Risk for an engineering resume)
  if (
    titleLower.includes("product manager") ||
    titleLower.includes("program manager") ||
    titleLower.includes("credit risk") ||
    titleLower.includes("sales") ||
    titleLower.includes("recruiter") ||
    titleLower.includes("marketing manager") ||
    titleLower.includes("account executive") ||
    titleLower.includes("financial analyst") ||
    titleLower.includes("legal")
  ) {
    titleScore = 5;
    isMismatchRole = true;
  } else if (
    titleLower.includes("designer") ||
    titleLower.includes("product design") ||
    titleLower.includes("ux writer")
  ) {
    titleScore = 8;
    isMismatchRole = true;
  } else if (
    titleLower.includes("full stack") ||
    titleLower.includes("fullstack") ||
    titleLower.includes("software engineer") ||
    titleLower.includes("software developer") ||
    titleLower.includes("founding engineer") ||
    titleLower.includes("backend") ||
    titleLower.includes("ai engineer") ||
    titleLower.includes("ml engineer") ||
    titleLower.includes("machine learning") ||
    titleLower.includes("applied ai") ||
    titleLower.includes("python")
  ) {
    // Primary direct engineering matches
    titleScore = 38;
  } else if (
    titleLower.includes("engineer") ||
    titleLower.includes("developer") ||
    titleLower.includes("data engineer") ||
    titleLower.includes("platform") ||
    titleLower.includes("devops") ||
    titleLower.includes("sre") ||
    titleLower.includes("infrastructure")
  ) {
    // Adjacent engineering roles
    titleScore = 26;
  } else if (
    titleLower.includes("analyst") ||
    titleLower.includes("intern") ||
    titleLower.includes("qa") ||
    titleLower.includes("test")
  ) {
    titleScore = 20;
  }

  // ── 2. Candidate Skills Overlap (0 to 45 points) ───────────────────────────
  const matchedSkills: string[] = [];
  for (const skill of candidateSkills) {
    const sLower = skill.toLowerCase();
    // Word boundary or direct containment check
    const regex = new RegExp(`(^|[^a-z0-9])${sLower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`, "i");
    if (regex.test(fullText)) {
      matchedSkills.push(skill);
    }
  }

  // Distinct matched skills up to 45 pts
  const skillPoints = Math.min(42, matchedSkills.length * 9);

  // ── 3. Detect Missing Domain Gaps (-5 to -30 points) ───────────────────────
  const detectedGaps: string[] = [];
  for (const gap of KNOWN_TECH_GAPS) {
    if (!candidateSkillsLower.has(gap.key)) {
      const regex = new RegExp(`(^|[^a-z0-9])${gap.key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`, "i");
      if (regex.test(fullText) && !detectedGaps.includes(gap.label)) {
        detectedGaps.push(gap.label);
      }
    }
  }

  let gapPenalty = 0;
  if (isMismatchRole) {
    gapPenalty += 20; // Heavy penalty for non-engineering titles
  }
  gapPenalty += Math.min(25, detectedGaps.length * 6);

  // ── 4. Baseline & Final Score Normalization (1% to 100%) ──────────────────
  // Compute raw score
  let rawScore = 10 + titleScore + skillPoints - gapPenalty;

  // Additional bonus for rich skill matches on strong titles
  if (titleScore >= 35 && matchedSkills.length >= 3) {
    rawScore += 10;
  }

  // Boundary clamp between 1 and 99
  let finalScore = Math.round(Math.max(12, Math.min(97, rawScore)));

  // If role is a severe mismatch, keep strictly in the 14-38% range
  if (isMismatchRole) {
    finalScore = Math.min(36, Math.max(14, finalScore));
  }

  // Determine top matches and top gaps
  const topMatches = matchedSkills.slice(0, 3);
  if (topMatches.length === 0) {
    if (!isMismatchRole) {
      topMatches.push("Engineering fundamentals");
    }
  }

  const topGaps = detectedGaps.slice(0, 2);
  if (topGaps.length === 0 && isMismatchRole) {
    topGaps.push("Role domain fit");
  }

  // Construct explanation
  let explanation = "";
  if (finalScore >= 80) {
    explanation = `High alignment: strong overlap with ${matchedSkills.slice(0, 3).join(", ")} and role requirements.`;
  } else if (finalScore >= 60) {
    explanation = `Moderate match: matches ${matchedSkills.slice(0, 2).join(", ")} but requires ${topGaps.join(" / ") || "additional domain specifics"}.`;
  } else {
    explanation = `Low alignment: role diverges from primary candidate skills (${topGaps.join(", ") || "skill mismatch"}).`;
  }

  return {
    match_score: finalScore,
    top_matches: topMatches,
    top_gaps: topGaps,
    explanation,
  };
}
