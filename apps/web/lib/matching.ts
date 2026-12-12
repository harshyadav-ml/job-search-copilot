/**
 * apps/web/lib/matching.ts
 *
 * Evidence-grounded resume-to-role fit evaluator.
 * Evaluates each job opportunity strictly against the candidate's actual uploaded resume
 * (skills, projects, summary, domain focus, seniority/experience level, and location eligibility).
 * Never emits hardcoded baseline scores (like flat 48%) or invented "+Engineering fundamentals" badges.
 */

export interface CandidateProfileInput {
  skills?: string[];
  target_roles?: string[];
  summary?: string;
  resume_raw?: string;
  location?: string;
}

export interface MatchAnalysis {
  match_score: number; // Integer between 1 and 99
  top_matches: string[];
  top_gaps: string[];
  explanation: string;
}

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

export const DEFAULT_TARGET_ROLES = [
  "Software Engineer",
  "Full Stack Developer",
  "Backend Engineer",
  "AI Engineer",
  "ML Engineer",
  "Web Developer",
];

interface SkillSpec {
  label: string;
  patterns: RegExp[];
  aliases?: string[];
  domain?: "ml" | "web" | "backend" | "infra" | "data" | "mobile" | "qa" | "nontech";
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function wb(term: string): RegExp {
  return new RegExp(`(?:^|[^a-z0-9_+.#])${escapeRegex(term)}(?:$|[^a-z0-9_+.#])`, "i");
}

const TECH_AND_DOMAIN_SPECS: SkillSpec[] = [
  // Languages
  { label: "Python", patterns: [wb("python")], domain: "ml" },
  { label: "TypeScript", patterns: [wb("typescript"), wb("ts")], domain: "web" },
  { label: "JavaScript", patterns: [wb("javascript"), wb("es6")], domain: "web" },
  { label: "Java", patterns: [wb("java")], domain: "backend" },
  { label: "Golang", patterns: [wb("golang"), /(?:^|[^a-z0-9_+.#])Go(?:$|[^a-z0-9_+.#])/], domain: "backend" },
  { label: "Rust", patterns: [wb("rust")], domain: "backend" },
  { label: "C++", patterns: [/\bc\+\+\b/i, /\bc\/c\+\+/i], aliases: ["C/C++"], domain: "backend" },
  { label: "C#", patterns: [/\bc#\b/i, /\bcsharp\b/i], domain: "backend" },
  { label: ".NET", patterns: [/(?:^|[^a-z0-9])\.net\b/i, /\basp\.net\b/i], domain: "backend" },
  { label: "Ruby", patterns: [wb("ruby"), wb("rails"), wb("ruby on rails")], domain: "web" },
  { label: "PHP", patterns: [wb("php"), wb("laravel")], domain: "web" },
  { label: "Swift", patterns: [wb("swift"), wb("ios")], domain: "mobile" },
  { label: "Kotlin", patterns: [wb("kotlin")], domain: "mobile" },
  { label: "SQL", patterns: [wb("sql")], domain: "data" },

  // ML / AI / Data Science
  { label: "Machine Learning", patterns: [wb("machine learning"), wb("ml")], domain: "ml" },
  { label: "Deep Learning", patterns: [wb("deep learning"), wb("neural networks")], domain: "ml" },
  { label: "PyTorch", patterns: [wb("pytorch")], domain: "ml" },
  { label: "TensorFlow", patterns: [wb("tensorflow"), wb("keras")], domain: "ml" },
  { label: "Scikit-learn", patterns: [wb("scikit-learn"), wb("sklearn")], domain: "ml" },
  { label: "NumPy", patterns: [wb("numpy")], domain: "ml" },
  { label: "Pandas", patterns: [wb("pandas")], domain: "ml" },
  { label: "Matplotlib", patterns: [wb("matplotlib")], domain: "data" },
  { label: "Seaborn", patterns: [wb("seaborn")], domain: "data" },
  { label: "Computer Vision", patterns: [wb("computer vision"), wb("opencv"), wb("object detection"), wb("3d perception"), wb("image processing")], domain: "ml" },
  { label: "NLP", patterns: [wb("nlp"), wb("natural language processing")], domain: "ml" },
  { label: "LLMs / GenAI", patterns: [wb("llm"), wb("llms"), wb("large language model"), wb("generative ai"), wb("gen ai"), wb("rag"), wb("langchain")], domain: "ml" },
  { label: "Supervised Learning", patterns: [wb("supervised learning")], domain: "ml" },
  { label: "Classification", patterns: [wb("classification")], domain: "ml" },
  { label: "Regression", patterns: [wb("regression")], domain: "ml" },
  { label: "Clustering", patterns: [wb("clustering")], domain: "ml" },
  { label: "Time Series", patterns: [wb("time series"), wb("forecasting")], domain: "ml" },
  { label: "Data Analysis", patterns: [wb("data analysis"), wb("data analytics"), wb("exploratory data"), wb("data wrangling"), wb("eda")], domain: "data" },
  { label: "Data Visualization", patterns: [wb("data visualization"), wb("visualization")], domain: "data" },
  { label: "Power BI", patterns: [wb("power bi"), wb("powerbi")], domain: "data" },
  { label: "Tableau", patterns: [wb("tableau")], domain: "data" },
  { label: "Apache Spark", patterns: [wb("spark"), wb("pyspark")], domain: "data" },
  { label: "Kafka", patterns: [wb("kafka")], domain: "data" },
  { label: "Airflow", patterns: [wb("airflow")], domain: "data" },
  { label: "Snowflake", patterns: [wb("snowflake")], domain: "data" },
  { label: "Databricks", patterns: [wb("databricks")], domain: "data" },

  // Web / Backend / Databases
  { label: "React", patterns: [wb("react"), wb("reactjs"), wb("react.js")], domain: "web" },
  { label: "Next.js", patterns: [wb("next.js"), wb("nextjs")], domain: "web" },
  { label: "Angular", patterns: [wb("angular")], domain: "web" },
  { label: "Vue.js", patterns: [wb("vue"), wb("vuejs"), wb("vue.js")], domain: "web" },
  { label: "Node.js", patterns: [wb("node.js"), wb("nodejs")], domain: "web" },
  { label: "FastAPI", patterns: [wb("fastapi")], domain: "backend" },
  { label: "Django", patterns: [wb("django")], domain: "backend" },
  { label: "Flask", patterns: [wb("flask")], domain: "backend" },
  { label: "Spring Boot", patterns: [wb("spring boot"), wb("spring")], domain: "backend" },
  { label: "GraphQL", patterns: [wb("graphql")], domain: "backend" },
  { label: "APIs / REST", patterns: [wb("rest api"), wb("rest apis"), wb("restful"), wb("apis"), wb("api")], domain: "backend" },
  { label: "PostgreSQL", patterns: [wb("postgresql"), wb("postgres")], domain: "backend" },
  { label: "MongoDB", patterns: [wb("mongodb")], domain: "backend" },
  { label: "MySQL", patterns: [wb("mysql")], domain: "backend" },
  { label: "Redis", patterns: [wb("redis")], domain: "backend" },
  { label: "Tailwind CSS", patterns: [wb("tailwind"), wb("tailwind css")], domain: "web" },
  { label: "Flutter / React Native", patterns: [wb("flutter"), wb("react native")], domain: "mobile" },

  // Cloud / DevOps / Infra
  { label: "Docker", patterns: [wb("docker"), wb("containers")], domain: "infra" },
  { label: "Kubernetes", patterns: [wb("kubernetes"), wb("k8s")], domain: "infra" },
  { label: "AWS", patterns: [wb("aws"), wb("amazon web services")], domain: "infra" },
  { label: "GCP", patterns: [wb("gcp"), wb("google cloud")], domain: "infra" },
  { label: "Azure", patterns: [wb("azure")], domain: "infra" },
  { label: "Terraform", patterns: [wb("terraform")], domain: "infra" },
  { label: "CI/CD", patterns: [wb("ci/cd"), wb("cicd"), wb("github actions")], domain: "infra" },
  { label: "Linux", patterns: [wb("linux"), wb("unix")], domain: "infra" },
  { label: "Git", patterns: [wb("git"), wb("github")], domain: "backend" },

  // QA / Non-engineering domains
  { label: "QA Automation", patterns: [wb("selenium"), wb("cypress"), wb("playwright"), wb("quality assurance"), wb("test automation")], domain: "qa" },
  { label: "Product Management", patterns: [wb("product management"), wb("product manager"), wb("roadmap")], domain: "nontech" },
  { label: "Direct Sales", patterns: [wb("account executive"), wb("b2b sales"), wb("quota"), wb("cold calling"), wb("sales pipeline")], domain: "nontech" },
  { label: "Marketing / Content", patterns: [wb("account based marketing"), wb("social media content"), wb("seo"), wb("copywriting")], domain: "nontech" },
  { label: "Credit Risk / Finance", patterns: [wb("credit risk"), wb("underwriting"), wb("financial modeling")], domain: "nontech" },
  { label: "Recruiting / HR", patterns: [wb("recruiting"), wb("talent acquisition")], domain: "nontech" },
];

type SeniorityTier = "intern" | "entry" | "mid" | "senior";
type DomainCluster = "ml_data" | "backend" | "web_fullstack" | "mobile" | "infra_devops" | "qa" | "nontech" | "general_swe";

function detectCandidateSeniority(resumeTextLower: string): { tier: SeniorityTier; explicitYears: number } {
  let maxYears = 0;
  const yearMatches = Array.from(resumeTextLower.matchAll(/\b(\d{1,2})\+?\s*years?(?:\s+of)?\s+(?:experience|industry|engineering|development|software)\b/g));
  for (const m of yearMatches) {
    const n = parseInt(m[1], 10);
    if (Number.isFinite(n) && n <= 35 && n > maxYears) maxYears = n;
  }

  if (maxYears >= 5) return { tier: "senior", explicitYears: maxYears };
  if (maxYears >= 2) return { tier: "mid", explicitYears: maxYears };

  const hasStudentOrIntern =
    /\b(b\.?tech|bachelor|undergraduate|student|pursuing|2026|2027|2028|intern|internship|fresher)\b/i.test(resumeTextLower);
  if (hasStudentOrIntern && maxYears === 0) {
    return { tier: "intern", explicitYears: 0 };
  }
  return { tier: maxYears === 1 ? "entry" : "mid", explicitYears: maxYears };
}

function detectCandidateDomains(skills: string[], resumeLower: string): Set<DomainCluster> {
  const domains = new Set<DomainCluster>();
  const joined = `${skills.join(" ").toLowerCase()} ${resumeLower}`;

  if (/\b(machine learning|deep learning|scikit-learn|pytorch|tensorflow|numpy|pandas|data analysis|naive bayes|classification|regression|nlp|llm|ai)\b/.test(joined)) {
    domains.add("ml_data");
  }
  if (/\b(react|next\.js|angular|vue|frontend|tailwind|html|css|typescript)\b/.test(joined)) {
    domains.add("web_fullstack");
  }
  if (/\b(fastapi|django|flask|node\.js|express|spring|golang|postgresql|mongodb|rest api)\b/.test(joined)) {
    domains.add("backend");
  }
  if (/\b(kubernetes|terraform|aws|gcp|azure|devops|sre)\b/.test(joined)) {
    domains.add("infra_devops");
  }
  if (/\b(swift|kotlin|flutter|react native|ios|android)\b/.test(joined)) {
    domains.add("mobile");
  }
  if (/\b(python|c\+\+|java|sql|git|software)\b/.test(joined)) {
    domains.add("general_swe");
  }
  return domains;
}

function detectJobSeniority(titleLower: string, descLower: string): { tier: SeniorityTier; requiredYears: number } {
  let reqYears = 0;
  for (const m of Array.from(`${titleLower} ${descLower}`.matchAll(/\b(\d{1,2})\s*(?:\+|-\s*\d{1,2})?\s*years?(?:\s+of)?\s+(?:experience|exp\b)/g))) {
    const n = parseInt(m[1], 10);
    if (Number.isFinite(n) && n <= 25 && n > reqYears) reqYears = n;
  }

  if (/\b(intern|internship|trainee|apprentice|co-op)\b/.test(titleLower)) {
    return { tier: "intern", requiredYears: 0 };
  }
  if (/\b(senior|sr\.?|staff|principal|lead|architect|head of|director|vp|iii)\b/.test(titleLower) || reqYears >= 4) {
    return { tier: "senior", requiredYears: reqYears };
  }
  if (/\b(associate|junior|jr\.?|entry|fresher|graduate)\b/.test(titleLower) || (reqYears > 0 && reqYears <= 2)) {
    return { tier: "entry", requiredYears: reqYears };
  }
  return { tier: "mid", requiredYears: reqYears };
}

function detectJobDomain(titleLower: string, fullTextLower: string): DomainCluster {
  if (
    /\b(product manager|program manager|project manager|account executive|sales|marketing|content creator|recruiter|hr|credit risk|business development|operations manager|customer success)\b/.test(
      titleLower
    ) &&
    !/\b(machine learning|ml|ai engineer|python)\b/.test(titleLower)
  ) {
    return "nontech";
  }
  if (/\b(qa|quality assurance|sdet|test engineer|manual testing)\b/.test(titleLower)) {
    return "qa";
  }
  if (/\b(machine learning|ml|ai|data scien|data analy|deep learning|nlp|computer vision|llm|genai|gen ai)\b/.test(titleLower)) {
    return "ml_data";
  }
  if (/\b(devops|sre|infrastructure|kubernetes|cloud engineer|platform engineer|site reliability)\b/.test(titleLower)) {
    return "infra_devops";
  }
  if (/\b(ios|android|mobile|flutter|react native)\b/.test(titleLower)) {
    return "mobile";
  }
  if (/\b(frontend|front-end|react|ui developer|web designer)\b/.test(titleLower)) {
    return "web_fullstack";
  }
  if (/\b(backend|back-end|api|data engineer|python)\b/.test(titleLower)) {
    return "backend";
  }
  if (/\b(machine learning|scikit-learn|pytorch|tensorflow|data science|pandas|numpy)\b/.test(fullTextLower)) {
    return "ml_data";
  }
  return "general_swe";
}

function candidateHasSpec(
  spec: SkillSpec,
  candidateSkillsLower: Set<string>,
  resumeTextLower: string
): boolean {
  const labelLower = spec.label.toLowerCase();
  if (candidateSkillsLower.has(labelLower)) return true;

  const normalizeCompact = (v: string) => v.replace(/[.\-_\s]/g, "");
  const labelCompact = normalizeCompact(labelLower);

  for (const s of Array.from(candidateSkillsLower)) {
    if (s === labelLower || (labelCompact.length >= 3 && normalizeCompact(s) === labelCompact)) {
      return true;
    }
    const tokens = s.split(/[^a-z0-9+#]+/).filter(Boolean);
    if (tokens.includes(labelLower)) {
      return true;
    }
    // Only allow partial substring matching on longer multi-char skill names (>= 5 chars)
    if (s.length >= 5 && labelLower.length >= 5 && (s.includes(labelLower) || labelLower.includes(s))) {
      return true;
    }
  }
  if (spec.aliases?.some((a) => candidateSkillsLower.has(a.toLowerCase()))) return true;
  if (resumeTextLower) {
    return spec.patterns.some((p) => p.test(resumeTextLower));
  }
  return false;
}

/**
 * Computes an authentic, resume-specific fit score (1–99%), matched skills, and concrete gaps.
 */
export function computeJobMatch(
  job: {
    title: string;
    company?: string;
    description?: string;
    tags?: string[] | string;
    source?: string;
    location?: string;
  },
  profile?: CandidateProfileInput | null
): MatchAnalysis {
  const resumeRaw = profile?.resume_raw || "";
  const resumeLower = `${resumeRaw} ${profile?.summary || ""}`.toLowerCase();
  const candidateSkills =
    profile?.skills && profile.skills.length > 0
      ? profile.skills
      : resumeRaw
      ? extractResumeSnapshot(resumeRaw).skills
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
  const isGenericBoilerplateJd =
    descLower.includes("relevant skills & stack: software development, problem solving, apis") ||
    descLower.length < 180;

  // 1. Extract all technical & domain requirements explicitly present in the JD
  const jdMatchedSpecs: Array<{ spec: SkillSpec; inTitle: boolean }> = [];
  const jdMissingSpecs: Array<{ spec: SkillSpec; inTitle: boolean }> = [];

  for (const spec of TECH_AND_DOMAIN_SPECS) {
    const inTitle = spec.patterns.some((p) => p.test(titleLower));
    const inJob = inTitle || spec.patterns.some((p) => p.test(fullText));
    if (!inJob) continue;

    if (candidateHasSpec(spec, candidateSkillsLower, resumeLower)) {
      jdMatchedSpecs.push({ spec, inTitle });
    } else {
      jdMissingSpecs.push({ spec, inTitle });
    }
  }

  // Sort matched & missing so title-level requirements appear first
  jdMatchedSpecs.sort((a, b) => Number(b.inTitle) - Number(a.inTitle));
  jdMissingSpecs.sort((a, b) => Number(b.inTitle) - Number(a.inTitle));

  const totalJdReqs = jdMatchedSpecs.length + jdMissingSpecs.length;

  // 2. Compute technical requirement coverage (0–46 pts)
  let skillScore = 0;
  if (totalJdReqs >= 2) {
    const weightedMatches = jdMatchedSpecs.reduce((acc, m) => acc + (m.inTitle ? 1.5 : 1), 0);
    const weightedTotal =
      weightedMatches + jdMissingSpecs.reduce((acc, m) => acc + (m.inTitle ? 1.5 : 1), 0);
    const ratio = weightedMatches / Math.max(1, weightedTotal);
    const breadthBonus = Math.min(8, jdMatchedSpecs.length * 1.8);
    skillScore = ratio * 38 + breadthBonus;
  } else if (totalJdReqs === 1) {
    skillScore = jdMatchedSpecs.length === 1 ? 24 : 4;
  } else {
    skillScore = 4;
  }

  // Generic boilerplate JDs without specific stack details cannot score high artificially
  if (isGenericBoilerplateJd && jdMatchedSpecs.length <= 1) {
    skillScore = Math.min(skillScore, 18);
  }

  // 3. Domain & Target Role Alignment (0–24 pts)
  const candDomains = detectCandidateDomains(candidateSkills, resumeLower);
  const jobDomain = detectJobDomain(titleLower, fullText);
  let domainScore = 6;

  if (jobDomain === "nontech") {
    domainScore = 0;
  } else if (candDomains.has(jobDomain)) {
    domainScore = 24;
  } else if (
    (jobDomain === "backend" && candDomains.has("ml_data") && fullText.includes("python")) ||
    (jobDomain === "general_swe" && (candDomains.has("ml_data") || candDomains.has("backend") || candDomains.has("web_fullstack")))
  ) {
    domainScore = isGenericBoilerplateJd ? 11 : 15;
  } else if (jobDomain === "qa" || jobDomain === "mobile" || jobDomain === "infra_devops" || jobDomain === "web_fullstack") {
    domainScore = 5;
  }

  // Explicit target_roles boost if the candidate stated target roles and title matches
  if (profile?.target_roles && profile.target_roles.length > 0) {
    const matchesTarget = profile.target_roles.some(
      (r) => r.trim().length > 2 && titleLower.includes(r.trim().toLowerCase())
    );
    if (matchesTarget) domainScore = Math.min(26, domainScore + 4);
  }

  // 4. Resume Content & Project Evidence Overlap (0–14 pts)
  let evidenceScore = 0;
  if (resumeLower) {
    const evidenceTerms = Array.from(
      new Set(
        resumeLower
          .replace(/[^a-z0-9+.#/\s-]/g, " ")
          .split(/\s+/)
          .filter(
            (w) =>
              w.length >= 5 &&
              !/^(using|built|across|about|strong|hands-on|experience|student|india|gmail|https|projects|skills|education|summary|results|pipeline|records|model|models|metrics)$/.test(
                w
              )
          )
      )
    );
    let termHits = 0;
    for (const term of evidenceTerms.slice(0, 80)) {
      if (fullText.includes(term)) termHits++;
    }
    evidenceScore = Math.min(14, termHits * 2.2);
  }

  // 5. Seniority & Experience Fit (-28 to +15 pts)
  const candSeniority = detectCandidateSeniority(resumeLower);
  const jobSeniority = detectJobSeniority(titleLower, descLower);
  let seniorityAdjustment = 0;
  const extraGaps: string[] = [];

  if (candSeniority.tier === "intern" || candSeniority.tier === "entry") {
    if (jobSeniority.tier === "intern") {
      seniorityAdjustment = 15;
    } else if (jobSeniority.tier === "entry") {
      seniorityAdjustment = 11;
    } else if (jobSeniority.tier === "mid") {
      seniorityAdjustment = -4;
    } else if (jobSeniority.tier === "senior") {
      seniorityAdjustment = -25;
      extraGaps.push(
        jobSeniority.requiredYears >= 4
          ? `${jobSeniority.requiredYears}+ yrs experience`
          : /\bstaff\b/i.test(titleLower)
          ? "Staff-level seniority"
          : "Senior-level experience"
      );
    }
  } else if (candSeniority.tier === "mid") {
    if (jobSeniority.tier === "senior" && jobSeniority.requiredYears >= 6) {
      seniorityAdjustment = -10;
      extraGaps.push(`${jobSeniority.requiredYears}+ yrs experience`);
    } else if (jobSeniority.tier === "mid" || jobSeniority.tier === "entry") {
      seniorityAdjustment = 8;
    }
  } else if (candSeniority.tier === "senior") {
    if (jobSeniority.tier === "senior") seniorityAdjustment = 12;
    else if (jobSeniority.tier === "intern") seniorityAdjustment = -12;
  }

  // 6. Location / Region Eligibility Check (-16 pts when job explicitly restricts to another region)
  const candLocationLower = (profile?.location || (resumeLower.includes("india") ? "india" : "")).toLowerCase();
  let locationPenalty = 0;
  if (candLocationLower.includes("india")) {
    if (
      /\b(united states, canada|us\/canada only|latin america|latam only|eu only|europe only|uk only|south america only)\b/i.test(
        `${titleLower} ${descLower}`
      )
    ) {
      locationPenalty = 16;
      extraGaps.push("Region restricted");
    }
  }

  // Combine & clamp
  let rawScore = skillScore + domainScore + evidenceScore + seniorityAdjustment - locationPenalty;

  // Hard caps so mismatched roles never falsely look like strong matches
  if (jobDomain === "nontech") {
    rawScore = Math.min(22, rawScore);
  }
  if ((candSeniority.tier === "intern" || candSeniority.tier === "entry") && jobSeniority.tier === "senior") {
    rawScore = Math.min(44, rawScore);
  }
  if (isGenericBoilerplateJd && jdMatchedSpecs.length === 0) {
    rawScore = Math.min(38, rawScore);
  }

  const finalScore = Math.round(Math.max(5, Math.min(97, rawScore)));

  // Build truthful top_matches & top_gaps (never invent fake skills!)
  const topMatches = jdMatchedSpecs.map((m) => m.spec.label).slice(0, 3);
  const combinedGaps = Array.from(
    new Set([
      ...jdMissingSpecs.map((m) => m.spec.label),
      ...extraGaps,
      ...(jobDomain === "nontech" ? ["Non-engineering domain"] : []),
    ])
  );
  const topGaps = combinedGaps.slice(0, 3);

  // Build concise, factual explanation
  let explanation = "";
  if (finalScore >= 75) {
    explanation = `Strong match (${finalScore}%): matches ${
      topMatches.join(", ") || "role domain & seniority"
    }${topGaps.length > 0 ? `; consider highlighting ${topGaps.join(", ")}` : ""}.`;
  } else if (finalScore >= 50) {
    explanation = `Moderate match (${finalScore}%): ${
      topMatches.length > 0 ? `matches ${topMatches.join(", ")}` : "partial domain overlap"
    }${topGaps.length > 0 ? `, missing ${topGaps.join(", ")}` : ""}.`;
  } else {
    explanation = `Low selection odds (${finalScore}%): ${
      topGaps.length > 0 ? `gaps in ${topGaps.join(", ")}` : "limited skill and role overlap"
    }.`;
  }

  return {
    match_score: finalScore,
    top_matches: topMatches,
    top_gaps: topGaps,
    explanation,
  };
}

const KNOWN_RESUME_SKILLS = [
  "Python", "TypeScript", "JavaScript", "React", "Next.js", "Node.js", "FastAPI", "Django", "Flask",
  "Go", "Golang", "Rust", "Java", "C++", "C#", ".NET", "Ruby", "PHP", "Swift", "Kotlin",
  "PostgreSQL", "MySQL", "MongoDB", "Redis", "SQLite", "SQL", "Elasticsearch", "Snowflake",
  "Docker", "Kubernetes", "AWS", "GCP", "Azure", "Terraform", "Git", "GitHub", "Linux", "CI/CD",
  "PyTorch", "TensorFlow", "Scikit-learn", "NumPy", "Pandas", "Matplotlib", "Seaborn",
  "Jupyter", "Google Colab", "Spark", "Airflow", "Kafka", "Databricks", "Power BI", "Tableau",
  "Machine Learning", "Deep Learning", "Supervised Learning", "Unsupervised Learning",
  "Classification", "Regression", "Clustering", "Time Series", "Feature Scaling", "ROC-AUC",
  "Gaussian Naive Bayes", "Naive Bayes", "Data Analysis", "Data Visualization", "NLP", "LLM",
  "Computer Vision", "GraphQL", "REST APIs", "Tailwind CSS", "HTML", "CSS",
];

/**
 * Extracts contact identity and technical skills from raw resume text so
 * shortlist matching and PDF/email defaults reflect the user's actual resume.
 */
export function extractResumeSnapshot(
  resumeRaw: string,
  existingCandidate?: { name?: string; email?: string } | null
): {
  name: string;
  email: string;
  phone: string;
  location: string;
  linkedin: string;
  github: string;
  skills: string[];
  summary: string;
} {
  const text = (resumeRaw || "").replace(/-\r?\n([a-z])/g, "-$1");
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  const extractedEmail = emailMatch ? emailMatch[0] : "";
  const phoneMatch = text.match(/(?:\+?\d{1,3}[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}|\b[6-9]\d{9}\b)/);
  const linkedinMatch = text.match(/(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[a-zA-Z0-9_-]+/i);
  const githubMatch = text.match(/(?:https?:\/\/)?(?:www\.)?github\.com\/[a-zA-Z0-9_-]+/i);
  const locMatch = lines.slice(0, 6).join(" ").match(/\b([A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)?,\s*(?:India|USA|US|UK|Canada|[A-Z]{2}))\b/);

  let extractedName =
    existingCandidate?.name &&
    existingCandidate.name !== "Candidate" &&
    !existingCandidate.name.startsWith("%PDF")
      ? existingCandidate.name
      : "";
  if (!extractedName && lines.length > 0) {
    const candidateLine = lines[0].split(/[|•·,]/)[0].trim();
    if (
      candidateLine.length >= 2 &&
      candidateLine.length <= 50 &&
      !candidateLine.includes("@") &&
      !/^https?:/i.test(candidateLine) &&
      !/^(resume|curriculum vitae|summary|experience|education|skills|profile)$/i.test(candidateLine)
    ) {
      extractedName = candidateLine;
    }
  }

  const skills: string[] = [];
  for (const tech of KNOWN_RESUME_SKILLS) {
    const escaped = tech.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(?:^|[^a-zA-Z0-9_])${escaped}(?:$|[^a-zA-Z0-9_])`, "i");
    if (regex.test(text) && !skills.includes(tech)) {
      skills.push(tech);
    }
  }

  return {
    name: extractedName || "Candidate",
    email: (existingCandidate?.email && existingCandidate.email.trim()) || extractedEmail,
    phone: phoneMatch ? phoneMatch[0] : "",
    location: locMatch ? locMatch[1] : "",
    linkedin: linkedinMatch ? linkedinMatch[0] : "",
    github: githubMatch ? githubMatch[0] : "",
    skills,
    summary: lines.slice(0, 6).join(" ").slice(0, 400),
  };
}
