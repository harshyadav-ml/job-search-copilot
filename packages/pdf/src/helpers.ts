import { measureTextWidthPt } from "./fonts.js";
import type {
  NormalizedEducationView,
  NormalizedExperienceView,
  NormalizedProjectView,
  NormalizedSkillLine,
  OnePageLayoutParams,
  PdfJobDescriptionProfile,
  PdfResumeGap,
  PdfResumeProfile,
  PdfRewrittenBullet,
  PdfTailoringRun,
  SummaryClaimWarning,
  WordDiffSegment,
} from "./types.js";

// A4 = 210mm x 297mm = 595.28pt x 841.89pt
export const MM_TO_PT = 72 / 25.4;
export const A4_WIDTH_PT = 595.28;
export const A4_HEIGHT_PT = 841.89;

// Tailored resume margins (Spec A2): 18mm left/right, 14mm top/bottom
export const RESUME_MARGIN_LR_PT = Number((18 * MM_TO_PT).toFixed(2)); // ~51.02pt
export const RESUME_MARGIN_TB_PT = Number((14 * MM_TO_PT).toFixed(2)); // ~39.69pt
export const RESUME_CONTENT_WIDTH_PT = A4_WIDTH_PT - RESUME_MARGIN_LR_PT * 2;
export const RESUME_CONTENT_HEIGHT_PT = A4_HEIGHT_PT - RESUME_MARGIN_TB_PT * 2;

// Comparison PDF margins (Spec B3): 15mm
export const COMPARISON_MARGIN_PT = Number((15 * MM_TO_PT).toFixed(2)); // ~42.52pt

export const ACCENT_NAVY = "#1F3A5F";

const MONTH_ABBRS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const MONTH_NAME_MAP: Record<string, string> = {
  jan: "Jan",
  january: "Jan",
  feb: "Feb",
  february: "Feb",
  mar: "Mar",
  march: "Mar",
  apr: "Apr",
  april: "Apr",
  may: "May",
  jun: "Jun",
  june: "Jun",
  jul: "Jul",
  july: "Jul",
  aug: "Aug",
  august: "Aug",
  sep: "Sep",
  sept: "Sep",
  september: "Sep",
  oct: "Oct",
  october: "Oct",
  nov: "Nov",
  november: "Nov",
  dec: "Dec",
  december: "Dec",
};

/**
 * Strips non-printable control chars and U+FFFD replacement glyphs without
 * altering any legitimate resume text, hyphens, numbers, percentages, or URLs.
 */
export function cleanPdfText(value: unknown): string {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFD]/g, "")
    .trim();
}

export function normalizeSingleDateToken(raw: string): string {
  const s = cleanPdfText(raw);
  if (!s) return "";
  if (/^(present|current|ongoing|now|till\s*date)$/i.test(s)) return "Present";

  // MM/YYYY or MM-YYYY
  const mmYyyy = s.match(/^(\d{1,2})[/-](\d{4})$/);
  if (mmYyyy) {
    const m = parseInt(mmYyyy[1], 10);
    if (m >= 1 && m <= 12) return `${MONTH_ABBRS[m - 1]} ${mmYyyy[2]}`;
  }

  // YYYY-MM or YYYY-MM-DD
  const iso = s.match(/^(\d{4})-(\d{1,2})(?:-\d{1,2})?$/);
  if (iso) {
    const m = parseInt(iso[2], 10);
    if (m >= 1 && m <= 12) return `${MONTH_ABBRS[m - 1]} ${iso[1]}`;
  }

  // Month YYYY (abbreviated or full)
  const monYear = s.match(/^([A-Za-z]+)\.?\s+(\d{4})$/);
  if (monYear) {
    const abbr = MONTH_NAME_MAP[monYear[1].toLowerCase()];
    if (abbr) return `${abbr} ${monYear[2]}`;
  }

  return s;
}

/**
 * Formats date ranges uniformly as "Mon YYYY – Mon YYYY" (or "Present").
 */
export function formatDateRange(raw: unknown): string {
  const clean = cleanPdfText(raw);
  if (!clean) return "";
  // Do not split a single ISO token like "2026-08" into two dates.
  if (/^\d{4}-\d{1,2}(?:-\d{1,2})?$/.test(clean) || /^\d{1,2}\/\d{4}$/.test(clean)) {
    return normalizeSingleDateToken(clean);
  }
  const parts = clean
    .split(/\s*[–—]\s*|\s+-\s+|\s+to\s+|(?<=\d{4})-(?=(?:\d|Present|Current|Ongoing|Now))/i)
    .filter(Boolean);
  if (parts.length === 2) {
    return `${normalizeSingleDateToken(parts[0])} – ${normalizeSingleDateToken(parts[1])}`;
  }
  return normalizeSingleDateToken(clean);
}

/**
 * Formats a human-readable date for ComparisonPDF cover block (e.g. "12 Dec 2026").
 */
export function formatDisplayDate(isoOrDate?: string): string {
  const d = isoOrDate ? new Date(isoOrDate) : new Date();
  if (Number.isNaN(d.getTime())) {
    return formatDisplayDate(undefined);
  }
  const day = d.getDate();
  const mon = MONTH_ABBRS[d.getMonth()];
  const year = d.getFullYear();
  return `${day} ${mon} ${year}`;
}

/**
 * Builds spec-compliant download filename: <Full_Name>_<Role>.pdf
 */
export function buildExportFilename(
  fullName: string | undefined,
  role: string | undefined,
  docType: "tailored" | "comparison" = "tailored"
): string {
  const cleanToken = (val: string, fallback: string) => {
    const cleaned = cleanPdfText(val)
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_|_$/g, "");
    return cleaned || fallback;
  };
  const safeName = cleanToken(fullName || "", "Candidate");
  const safeRole = cleanToken(role || "", "Resume");
  return docType === "comparison"
    ? `${safeName}_${safeRole}_Comparison.pdf`
    : `${safeName}_${safeRole}.pdf`;
}

export function extractShortLink(
  rawUrl: string | undefined,
  contextHint?: "education" | "project"
): { label: string; url: string } | null {
  const raw = cleanPdfText(rawUrl);
  if (!raw) return null;
  const match = raw.match(/https?:\/\/[^\s)]+/i) || raw.match(/\b(?:github\.com|colab\.research\.google\.com|drive\.google\.com)\/[^\s)]+/i);
  if (!match) return null;
  const cleanedMatch = match[0].replace(/[.,;!?]+$/, "");
  const fullUrl = cleanedMatch.startsWith("http") ? cleanedMatch : `https://${cleanedMatch}`;
  const low = fullUrl.toLowerCase();
  if (low.includes("colab.research.google.com") || low.endsWith(".ipynb")) {
    return { label: "Notebook", url: fullUrl };
  }
  if (low.includes("github.com")) {
    return { label: "GitHub", url: fullUrl };
  }
  if (contextHint === "education") {
    return { label: "Certificate", url: fullUrl };
  }
  if (low.includes("huggingface.co") || low.includes("streamlit") || low.includes("vercel.app")) {
    return { label: "Demo", url: fullUrl };
  }
  return { label: "Link", url: fullUrl };
}

export function formatContactHref(
  type: "email" | "phone" | "linkedin" | "github",
  rawValue: string
): { display: string; href: string } | null {
  const val = cleanPdfText(rawValue);
  if (!val || /^(n\/a|na|none|null|undefined|-+)$/i.test(val)) return null;
  if (type === "email") {
    return { display: val, href: `mailto:${val}` };
  }
  if (type === "phone") {
    const digits = val.replace(/[^+\d]/g, "");
    return { display: val, href: `tel:${digits || val}` };
  }
  const href = /^https?:\/\//i.test(val) ? val : `https://${val}`;
  const display = val.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/$/, "");
  return { display, href };
}

export function resolveFinalBulletText(bullet: PdfRewrittenBullet): string {
  if (bullet.confirmed === false || bullet.reviewAction === "revert") {
    return cleanPdfText(bullet.original);
  }
  if (bullet.reviewAction === "edit" && cleanPdfText(bullet.final_text)) {
    return cleanPdfText(bullet.final_text);
  }
  return cleanPdfText(bullet.tailored || bullet.original);
}

export function resolveDecisionLabel(bullet: PdfRewrittenBullet): "Accepted" | "Edited" | "Reverted" | null {
  if (bullet.reviewAction === "revert" || bullet.confirmed === false) return "Reverted";
  if (bullet.reviewAction === "edit") return "Edited";
  if (bullet.reviewAction === "accept" || bullet.confirmed === true) return "Accepted";
  return null;
}

const DEFAULT_SKILL_CATEGORY_RULES: Array<{ category: string; match: RegExp }> = [
  {
    category: "Languages & DB",
    match: /^(python|typescript|javascript|sql|postgresql|mysql|sqlite|c\+\+|c\/c\+\+|java|go|golang|rust|bash|r|scala|mongodb|redis)$/i,
  },
  {
    category: "AI & ML",
    match: /^(scikit-learn|numpy|pandas|pytorch|tensorflow|keras|groq.*|llama.*|prompt engineering|llm.*|nlp|deep learning|machine learning|supervised learning|unsupervised.*|gaussian naive bayes|feature scaling|roc-auc|classification|regression|clustering|matplotlib|seaborn|scipy|xgboost|lightgbm|transformers|rag|langchain|huggingface)$/i,
  },
  {
    category: "Backend & Web",
    match: /^(fastapi|next\.js|react|node\.js|express|django|flask|rest\s*apis?|graphql|pydantic|zod|prisma|html|css|tailwindcss|websockets)$/i,
  },
  {
    category: "Tools & DevOps",
    match: /^(docker|kubernetes|git|github|github actions|linux|aws|gcp|azure|selenium|beautifulsoup|pytest|google colab|jupyter|playwright|ci\/cd)$/i,
  },
];

function inferCategoryForSkill(skill: string): string {
  const s = skill.trim();
  for (const rule of DEFAULT_SKILL_CATEGORY_RULES) {
    if (rule.match.test(s)) return rule.category;
  }
  return "Core Competencies";
}

function jdRelevanceScore(term: string, jdTokens: string[]): number {
  const low = term.toLowerCase();
  let score = 0;
  for (let i = 0; i < jdTokens.length; i++) {
    const jt = jdTokens[i];
    if (!jt) continue;
    if (low === jt) {
      score += 20 - Math.min(i, 10);
    } else if (low.includes(jt) || jt.includes(low)) {
      score += 10 - Math.min(i, 8);
    }
  }
  return score;
}

/**
 * Organizes skills into plain "Category: item, item, item" lines ordered by JD
 * relevance while never rewriting, renaming, or inventing skills.
 */
export function organizeSkillCategories(
  resumeProfile: PdfResumeProfile | undefined,
  jdProfile: PdfJobDescriptionProfile | undefined,
  tailoredSkills: string[] | undefined
): NormalizedSkillLine[] {
  const jdTokens = [
    ...(jdProfile?.requiredSkills || []),
    ...(jdProfile?.tools || []),
    ...(jdProfile?.keywords || []),
    ...(jdProfile?.preferredSkills || []),
    jdProfile?.jobTitle || "",
  ]
    .map((s) => cleanPdfText(s).toLowerCase())
    .filter(Boolean);

  const rawCategories = Array.isArray(resumeProfile?.skillCategories)
    ? resumeProfile!.skillCategories!
    : [];
  const flatInput = (tailoredSkills && tailoredSkills.length > 0
    ? tailoredSkills
    : resumeProfile?.skills || []
  )
    .map(cleanPdfText)
    .filter((s) => Boolean(s) && !/^technical skills$/i.test(s));

  const lines: NormalizedSkillLine[] = [];

  if (rawCategories.length > 0) {
    const placed = new Set<string>();
    for (const cat of rawCategories) {
      const catName = cleanPdfText(cat.category).replace(/:\s*$/, "");
      if (!catName || /^technical skills$/i.test(catName)) continue;
      const items = (cat.skills || [])
        .map(cleanPdfText)
        .filter((s) => Boolean(s) && !/^technical skills$/i.test(s));
      if (items.length === 0) continue;
      items.forEach((it) => placed.add(it.toLowerCase()));
      lines.push({ category: catName, items });
    }
    // Include any verified skills from flatInput not yet represented
    for (const sk of flatInput) {
      if (placed.has(sk.toLowerCase())) continue;
      const targetCat = inferCategoryForSkill(sk);
      const existing = lines.find(
        (l) => l.category.toLowerCase() === targetCat.toLowerCase()
      );
      if (existing) {
        existing.items.push(sk);
      } else {
        lines.push({ category: targetCat, items: [sk] });
      }
      placed.add(sk.toLowerCase());
    }
  } else if (flatInput.length > 0) {
    const grouped = new Map<string, string[]>();
    for (const raw of flatInput) {
      // Support "Category: a, b, c" packed inside a flat skill string
      const colonIdx = raw.indexOf(":");
      if (colonIdx > 1 && colonIdx < 35 && raw.includes(",")) {
        const cat = cleanPdfText(raw.slice(0, colonIdx));
        const vals = raw
          .slice(colonIdx + 1)
          .split(",")
          .map(cleanPdfText)
          .filter(Boolean);
        if (cat && vals.length > 0 && !/^technical skills$/i.test(cat)) {
          const list = grouped.get(cat) || [];
          for (const v of vals) {
            if (!list.some((x) => x.toLowerCase() === v.toLowerCase())) list.push(v);
          }
          grouped.set(cat, list);
          continue;
        }
      }

      const cat = inferCategoryForSkill(raw);
      const list = grouped.get(cat) || [];
      if (!list.some((x) => x.toLowerCase() === raw.toLowerCase())) list.push(raw);
      grouped.set(cat, list);
    }
    for (const [category, items] of grouped.entries()) {
      lines.push({ category, items });
    }
  }

  // Sort items within each category by JD relevance (preserving relative order on ties)
  for (const line of lines) {
    line.items = line.items
      .map((item, idx) => ({ item, idx, score: jdRelevanceScore(item, jdTokens) }))
      .sort((a, b) => b.score - a.score || a.idx - b.idx)
      .map((x) => x.item);
  }

  // Sort categories by max/sum JD relevance (preserving original order on ties)
  return lines
    .map((line, idx) => {
      const totalScore = line.items.reduce(
        (acc, it) => acc + jdRelevanceScore(it, jdTokens),
        0
      );
      return { line, idx, totalScore };
    })
    .sort((a, b) => b.totalScore - a.totalScore || a.idx - b.idx)
    .map((x) => x.line);
}

export function normalizeEducationList(
  resumeProfile: PdfResumeProfile | undefined
): NormalizedEducationView[] {
  const list = Array.isArray(resumeProfile?.education) ? resumeProfile!.education! : [];
  return list
    .map((edu) => {
      const degree = cleanPdfText(edu.degree);
      const field = cleanPdfText(edu.field);
      const degreeLine =
        degree && field && !degree.toLowerCase().includes(field.toLowerCase())
          ? `${degree} (${field})`
          : degree || field || "Degree";
      const institution = cleanPdfText(edu.institution);
      const dates = formatDateRange(edu.graduationDate);
      const location = cleanPdfText(edu.location);
      const gpa = cleanPdfText(edu.gpa);
      const details = cleanPdfText(edu.details);
      const link = extractShortLink(edu.url, "education");
      return {
        degreeLine,
        institution,
        dates,
        location,
        gpa,
        details,
        link,
      };
    })
    .filter((e) => e.institution || e.degreeLine);
}

export function normalizeExperienceAndProjects(
  run: PdfTailoringRun
): {
  experiences: NormalizedExperienceView[];
  projects: NormalizedProjectView[];
} {
  const rp = run.resumeProfile || run.resume_profile;
  const tr = run.tailoredResume || run.tailored_resume;
  const jd = run.jdProfile || run.jd_profile;

  const origExperiences = Array.isArray(rp?.experience) ? rp!.experience! : [];
  const origProjects = Array.isArray(rp?.projects) ? rp!.projects! : [];
  const tailoredEntries = Array.isArray(tr?.tailoredExperience) ? tr!.tailoredExperience! : [];

  const projectNames = new Set(origProjects.map((p) => cleanPdfText(p.name).toLowerCase()));
  const isProjectEntry = (e: { company: string; title?: string }) =>
    cleanPdfText(e.title).toLowerCase() === "project" ||
    projectNames.has(cleanPdfText(e.company).toLowerCase());

  const tailoredWork = tailoredEntries.filter((e) => !isProjectEntry(e));
  const tailoredProjects = tailoredEntries.filter((e) => isProjectEntry(e));
  const tailoredProjectMap = new Map(
    tailoredProjects.map((e) => [cleanPdfText(e.company).toLowerCase(), e])
  );

  // Build Work Experience list (actual jobs/internships only)
  const experiences: NormalizedExperienceView[] = [];
  if (tailoredWork.length > 0) {
    for (const exp of tailoredWork) {
      const origMatch = origExperiences.find(
        (oe) =>
          cleanPdfText(oe.company).toLowerCase() === cleanPdfText(exp.company).toLowerCase() &&
          cleanPdfText(oe.title).toLowerCase() === cleanPdfText(exp.title).toLowerCase()
      );
      const rawDate =
        origMatch && (origMatch.startDate || origMatch.endDate)
          ? [cleanPdfText(origMatch.startDate), cleanPdfText(origMatch.endDate)]
              .filter(Boolean)
              .join(" – ")
          : "";
      const bullets = (exp.bullets || []).map(resolveFinalBulletText).filter(Boolean);
      if (bullets.length > 0 || cleanPdfText(exp.company)) {
        experiences.push({
          title: cleanPdfText(exp.title),
          company: cleanPdfText(exp.company),
          dates: formatDateRange(rawDate),
          bullets,
        });
      }
    }
  } else {
    for (const oe of origExperiences) {
      const rawDate = [cleanPdfText(oe.startDate), cleanPdfText(oe.endDate)]
        .filter(Boolean)
        .join(" – ");
      const bullets = (oe.bullets || []).map(cleanPdfText).filter(Boolean);
      experiences.push({
        title: cleanPdfText(oe.title),
        company: cleanPdfText(oe.company),
        dates: formatDateRange(rawDate),
        bullets,
      });
    }
  }

  const jdTokens = [
    ...(jd?.requiredSkills || []),
    ...(jd?.tools || []),
    ...(jd?.keywords || []),
    ...(jd?.preferredSkills || []),
  ]
    .map((s) => cleanPdfText(s).toLowerCase())
    .filter(Boolean);

  // Build Projects list (preserving order & computing JD bullet priority for overflow step 3)
  const baseProjects =
    origProjects.length > 0
      ? origProjects
      : tailoredProjects.map((tp) => ({
          name: tp.company,
          description: "",
          dates: "",
          url: "",
          bullets: [] as string[],
          technologies: [] as string[],
        }));

  const projects: NormalizedProjectView[] = baseProjects.map((proj) => {
    const key = cleanPdfText(proj.name).toLowerCase();
    const matched = tailoredProjectMap.get(key);
    const rawDesc = cleanPdfText(proj.description);
    const descUrl = extractShortLink(proj.url || rawDesc, "project");
    const strippedDesc = cleanPdfText(
      (descUrl ? rawDesc.replace(descUrl.url, "") : rawDesc).replace(/[|•]/g, " ")
    );
    const looksLikeDateDesc =
      strippedDesc.length > 0 &&
      strippedDesc.length <= 45 &&
      (/(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|present|current|ongoing)/i.test(strippedDesc) ||
        /\b\d{4}\b/.test(strippedDesc) ||
        /\b\d{1,2}[/-]\d{4}\b/.test(strippedDesc));
    const descDateCandidate = proj.dates
      ? cleanPdfText(proj.dates)
      : looksLikeDateDesc
        ? strippedDesc
        : "";

    const rawBulletTexts = matched
      ? (matched.bullets || []).map(resolveFinalBulletText).filter(Boolean)
      : (proj.bullets || []).map(cleanPdfText).filter(Boolean);

    // Filter out standalone raw URLs accidentally stored as bullets, lifting them to short link
    let fallbackLink = descUrl;
    const cleanBullets: Array<{ text: string; priorityScore: number }> = [];
    for (let i = 0; i < rawBulletTexts.length; i++) {
      const bText = rawBulletTexts[i];
      if (/^https?:\/\/\S+$/i.test(bText)) {
        if (!fallbackLink) fallbackLink = extractShortLink(bText, "project");
        continue;
      }
      const lower = bText.toLowerCase();
      let rel = 0;
      for (const t of jdTokens) {
        if (lower.includes(t)) rel += 10;
      }
      // Favor earlier bullets on tie (index 0 highest)
      cleanBullets.push({ text: bText, priorityScore: rel + Math.max(0, 5 - i) });
    }

    return {
      name: cleanPdfText(proj.name),
      dates: formatDateRange(descDateCandidate),
      technologies: (proj.technologies || []).map(cleanPdfText).filter(Boolean),
      link: fallbackLink,
      bullets: cleanBullets,
    };
  });

  return { experiences, projects };
}

function estimateWrappedLines(
  text: string,
  maxWidthPt: number,
  fontSize: number,
  variant: "regular" | "bold" | "italic" = "regular"
): number {
  const clean = cleanPdfText(text);
  if (!clean) return 0;
  const words = clean.split(/\s+/);
  let lines = 1;
  let currentLine = "";
  for (const w of words) {
    const candidate = currentLine ? `${currentLine} ${w}` : w;
    if (measureTextWidthPt(candidate, fontSize, variant) > maxWidthPt && currentLine) {
      lines++;
      currentLine = w;
    } else {
      currentLine = candidate;
    }
  }
  return lines;
}

function splitSummarySentences(summary: string): string[] {
  const clean = cleanPdfText(summary);
  if (!clean) return [];
  const matches = clean.match(/[^.!?]+(?:[.!?]+|$)/g);
  return matches ? matches.map((s) => s.trim()).filter(Boolean) : [clean];
}

function estimateResumeHeightPt(
  params: {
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
  },
  ctx: {
    hasHeadline: boolean;
    contactLineText: string;
    education: NormalizedEducationView[];
    skillLines: NormalizedSkillLine[];
  }
): number {
  const W = RESUME_CONTENT_WIDTH_PT;
  const lineH = params.bodyFontSize * params.lineHeight;
  const sectionHeaderH = 10.5 * 1.2 + 2.75 + params.sectionMarginTop + params.ruleMarginBottom;

  // Header
  let h = 20 * 1.15;
  if (ctx.hasHeadline) h += 11 * 1.25 + 2;
  h += estimateWrappedLines(ctx.contactLineText, W, 9.5) * 9.5 * 1.3 + 4;

  // Professional Summary
  if (params.summaryText) {
    h += sectionHeaderH;
    h += estimateWrappedLines(params.summaryText, W, params.bodyFontSize) * lineH;
  }

  // Education
  if (ctx.education.length > 0) {
    h += sectionHeaderH;
    for (let i = 0; i < ctx.education.length; i++) {
      const ed = ctx.education[i];
      const dateW = ed.dates ? measureTextWidthPt(ed.dates, params.dateFontSize) + 12 : 0;
      const titleCombo = ed.institution ? `${ed.degreeLine}, ${ed.institution}` : ed.degreeLine;
      h += estimateWrappedLines(titleCombo, W - dateW, params.bodyFontSize, "bold") * lineH;
      if (ed.location || ed.gpa) {
        h += params.bodyFontSize * 1.25;
      }
      if (ed.details) {
        h += estimateWrappedLines(ed.details, W, params.bodyFontSize) * lineH;
      }
      if (i < ctx.education.length - 1) h += Math.max(2, params.entryGap * 0.7);
    }
  }

  // Skills
  if (ctx.skillLines.length > 0) {
    h += sectionHeaderH;
    for (const sk of ctx.skillLines) {
      const lineStr = `${sk.category}: ${sk.items.join(", ")}`;
      h += estimateWrappedLines(lineStr, W, params.bodyFontSize) * lineH + 1.5;
    }
  }

  // Experience
  if (params.experiences.length > 0) {
    h += sectionHeaderH;
    for (let i = 0; i < params.experiences.length; i++) {
      const ex = params.experiences[i];
      const dateW = ex.dates ? measureTextWidthPt(ex.dates, params.dateFontSize) + 12 : 0;
      const head = ex.company ? `${ex.title} — ${ex.company}` : ex.title;
      h += estimateWrappedLines(head, W - dateW, params.bodyFontSize, "bold") * lineH + 1;
      for (const b of ex.bullets) {
        h += estimateWrappedLines(b, W - 12, params.bodyFontSize) * lineH + params.bulletGap;
      }
      if (i < params.experiences.length - 1) h += params.entryGap;
    }
  }

  // Projects
  if (params.projects.length > 0) {
    h += sectionHeaderH;
    for (let i = 0; i < params.projects.length; i++) {
      const p = params.projects[i];
      const dateW = p.dates ? measureTextWidthPt(p.dates, params.dateFontSize) + 12 : 0;
      h += estimateWrappedLines(p.name, W - dateW, params.bodyFontSize, "bold") * lineH + 1.5;
      if (p.technologies.length > 0 || p.link) {
        const subText = [
          p.technologies.length > 0 ? `Tech: ${p.technologies.join(", ")}` : "",
          p.link ? p.link.label : "",
        ]
          .filter(Boolean)
          .join(" | ");
        h += estimateWrappedLines(subText, W, 9.5, "italic") * 9.5 * 1.25 + 1.5;
      }
      for (const b of p.bullets) {
        h += estimateWrappedLines(b.text, W - 12, params.bodyFontSize) * lineH + params.bulletGap;
      }
      if (i < params.projects.length - 1) h += params.entryGap;
    }
  }

  const optionalLists = [params.certifications, params.achievements, params.positions];
  for (const list of optionalLists) {
    if (list.length > 0) {
      h += sectionHeaderH;
      for (const item of list) {
        h += estimateWrappedLines(item, W - 12, params.bodyFontSize) * lineH + params.bulletGap;
      }
    }
  }

  return h;
}

/**
 * Computes the single-page fit parameters for TailoredResumePDF following Spec A2:
 *   0. Default spec metrics (10pt body, 1.3 line-height, 10pt/4pt/6pt/2pt spacing)
 *   1. Tighten spacing first (down to 9.5pt body floor)
 *   2. Shorten Professional Summary (trailing sentence removal, never altering words)
 *   3. Drop lowest-priority bullet of lowest-priority project
 */
export function planTailoredOnePageLayout(
  input: {
    hasHeadline: boolean;
    contactLineText: string;
    summaryText: string;
    education: NormalizedEducationView[];
    skillLines: NormalizedSkillLine[];
    experiences: NormalizedExperienceView[];
    projects: NormalizedProjectView[];
    certifications: string[];
    achievements: string[];
    positions: string[];
  },
  minForceStep: 0 | 1 | 2 | 3 = 0
): OnePageLayoutParams {
  const SAFE_HEIGHT = RESUME_CONTENT_HEIGHT_PT - 14; // small PDFKit baseline cushion

  const cloneProjects = (list: NormalizedProjectView[]) =>
    list.map((p) => ({ ...p, bullets: [...p.bullets] }));
  const cloneExperiences = (list: NormalizedExperienceView[]) =>
    list.map((e) => ({ ...e, bullets: [...e.bullets] }));

  // Step 0: Default A2/A3/A6 spec
  const step0: OnePageLayoutParams = {
    bodyFontSize: 10,
    lineHeight: 1.3,
    dateFontSize: 9.5,
    sectionMarginTop: 10,
    ruleMarginBottom: 4,
    entryGap: 6,
    bulletGap: 2,
    summaryText: input.summaryText,
    experiences: cloneExperiences(input.experiences),
    projects: cloneProjects(input.projects),
    certifications: [...input.certifications],
    achievements: [...input.achievements],
    positions: [...input.positions],
    fitStepApplied: 0,
  };

  if (minForceStep === 0 && estimateResumeHeightPt(step0, input) <= SAFE_HEIGHT) {
    return step0;
  }

  // Step 1: Progressive spacing tightening + min body size 9.5pt
  const step1Variants: Array<Partial<OnePageLayoutParams>> = [
    { sectionMarginTop: 8, ruleMarginBottom: 3, entryGap: 4.5, bulletGap: 1.5, lineHeight: 1.25, bodyFontSize: 10 },
    { sectionMarginTop: 7, ruleMarginBottom: 2.5, entryGap: 4, bulletGap: 1, lineHeight: 1.22, bodyFontSize: 9.75 },
    { sectionMarginTop: 6, ruleMarginBottom: 2, entryGap: 3.5, bulletGap: 1, lineHeight: 1.18, bodyFontSize: 9.5 },
  ];

  let bestStep1: OnePageLayoutParams = {
    ...step0,
    ...step1Variants[step1Variants.length - 1],
    fitStepApplied: 1,
  };
  for (const variant of step1Variants) {
    const candidate: OnePageLayoutParams = { ...step0, ...variant, fitStepApplied: 1 };
    if (minForceStep <= 1 && estimateResumeHeightPt(candidate, input) <= SAFE_HEIGHT) {
      return candidate;
    }
    bestStep1 = candidate;
  }

  // Step 2: Shorten summary cleanly sentence-by-sentence
  const sentences = splitSummarySentences(input.summaryText);
  let bestStep2: OnePageLayoutParams = { ...bestStep1, fitStepApplied: 2 };
  if (sentences.length > 1) {
    for (let keep = sentences.length - 1; keep >= 1; keep--) {
      const candidate: OnePageLayoutParams = {
        ...bestStep1,
        summaryText: sentences.slice(0, keep).join(" "),
        fitStepApplied: 2,
      };
      bestStep2 = candidate;
      if (minForceStep <= 2 && estimateResumeHeightPt(candidate, input) <= SAFE_HEIGHT) {
        return candidate;
      }
    }
  } else if (minForceStep <= 2 && estimateResumeHeightPt(bestStep2, input) <= SAFE_HEIGHT) {
    return bestStep2;
  }

  // Step 3: Drop lowest-priority bullet of lowest-priority project iteratively,
  // then optional tail items, then trailing experience bullets if still overflowing.
  const step3Projects = cloneProjects(input.projects);
  const step3Experiences = cloneExperiences(input.experiences);
  const step3Certs = [...input.certifications];
  const step3Achievements = [...input.achievements];
  const step3Positions = [...input.positions];

  const candidate3: OnePageLayoutParams = {
    ...bestStep2,
    experiences: step3Experiences,
    projects: step3Projects,
    certifications: step3Certs,
    achievements: step3Achievements,
    positions: step3Positions,
    fitStepApplied: 3,
  };

  while (estimateResumeHeightPt(candidate3, input) > SAFE_HEIGHT || minForceStep === 3) {
    // 3a. Drop lowest-priority bullet of lowest-priority project (keeping >= 1 bullet)
    let targetProjIdx = -1;
    let lowestProjectTotal = Infinity;
    for (let i = step3Projects.length - 1; i >= 0; i--) {
      const proj = step3Projects[i];
      if (proj.bullets.length <= 1) continue;
      const projScore = proj.bullets.reduce((s, b) => s + b.priorityScore, 0);
      if (projScore < lowestProjectTotal) {
        lowestProjectTotal = projScore;
        targetProjIdx = i;
      }
    }
    if (targetProjIdx !== -1) {
      const targetBullets = step3Projects[targetProjIdx].bullets;
      let worstBulletIdx = targetBullets.length - 1;
      let worstScore = Infinity;
      for (let bi = targetBullets.length - 1; bi >= 0; bi--) {
        if (targetBullets[bi].priorityScore < worstScore) {
          worstScore = targetBullets[bi].priorityScore;
          worstBulletIdx = bi;
        }
      }
      targetBullets.splice(worstBulletIdx, 1);
      if (minForceStep === 3 && estimateResumeHeightPt(candidate3, input) <= SAFE_HEIGHT) {
        break;
      }
      continue;
    }

    // 3b. Drop trailing optional section items (positions -> achievements -> certifications)
    if (step3Positions.length > 0) {
      step3Positions.pop();
    } else if (step3Achievements.length > 0) {
      step3Achievements.pop();
    } else if (step3Certs.length > 0) {
      step3Certs.pop();
    } else {
      // 3c. Trim trailing bullets from lowest/last experience entry (keeping >= 1 bullet)
      let trimmedExp = false;
      for (let i = step3Experiences.length - 1; i >= 0; i--) {
        if (step3Experiences[i].bullets.length > 1) {
          step3Experiences[i].bullets.pop();
          trimmedExp = true;
          break;
        }
      }
      if (!trimmedExp) break;
    }

    if (minForceStep === 3 && estimateResumeHeightPt(candidate3, input) <= SAFE_HEIGHT) {
      break;
    }
  }

  return candidate3;
}

/**
 * Word-level LCS diff highlighting added or changed words in the Tailored column.
 */
export function computeWordDiff(originalText: string, tailoredText: string): WordDiffSegment[] {
  const orig = cleanPdfText(originalText);
  const tail = cleanPdfText(tailoredText);
  if (!tail) return [];
  if (orig === tail) return [{ text: tail, changed: false }];

  const a = orig.split(/\s+/).filter(Boolean);
  const b = tail.split(/\s+/).filter(Boolean);
  const m = a.length;
  const n = b.length;

  // Standard LCS DP table
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i].toLowerCase() === b[j].toLowerCase()) {
        dp[i][j] = 1 + dp[i + 1][j + 1];
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const matchedB = new Array(n).fill(false);
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i].toLowerCase() === b[j].toLowerCase()) {
      matchedB[j] = true;
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }

  // Merge adjacent runs with the same `changed` flag cleanly
  const segments: WordDiffSegment[] = [];
  for (let k = 0; k < b.length; k++) {
    const isChanged = !matchedB[k];
    const token = b[k];
    const last = segments[segments.length - 1];
    if (last && last.changed === isChanged) {
      last.text = `${last.text} ${token}`;
    } else {
      segments.push({
        text: segments.length > 0 ? ` ${token}` : token,
        changed: isChanged,
      });
    }
  }
  return segments;
}

/**
 * Computes Matched, Added by tailoring, and Still missing JD keywords for ComparisonPDF.
 */
export function extractKeywordBreakdown(run: PdfTailoringRun): {
  matched: string[];
  addedByTailoring: string[];
  stillMissing: string[];
} {
  const rp = run.resumeProfile || run.resume_profile;
  const tr = run.tailoredResume || run.tailored_resume;
  const jd = run.jdProfile || run.jd_profile;
  const scoreTailored = run.tailoredScore || run.tailored_score;

  const candidates = [
    ...(jd?.requiredSkills || []),
    ...(jd?.tools || []),
    ...(jd?.keywords || []),
    ...(jd?.preferredSkills || []),
    ...(scoreTailored?.criticalMissingRequirements || []),
  ]
    .map(cleanPdfText)
    .filter(Boolean);

  const uniqueKeywords: string[] = [];
  const seen = new Set<string>();
  for (const kw of candidates) {
    const key = kw.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      uniqueKeywords.push(kw);
    }
  }

  const originalCorpus = [
    rp?.summary || "",
    ...(rp?.skills || []),
    ...(rp?.skillCategories || []).flatMap((c) => c.skills),
    ...(rp?.experience || []).flatMap((e) => e.bullets),
    ...(rp?.projects || []).flatMap((p) => [...p.bullets, ...(p.technologies || [])]),
    ...(rp?.education || []).map((e) => `${e.degree} ${e.field || ""} ${e.details || ""}`),
    ...(tr?.tailoredExperience || []).flatMap((e) => e.bullets.map((b) => b.original)),
  ]
    .join(" \n ")
    .toLowerCase();

  const normalizedTailoredViews = normalizeExperienceAndProjects(run);
  const tailoredCorpus = [
    tr?.tailoredSummary || rp?.summary || "",
    ...(tr?.tailoredSkills || rp?.skills || []),
    ...(rp?.skillCategories || []).flatMap((c) => c.skills),
    ...(tr?.tailoredExperience || []).flatMap((e) => e.bullets.map(resolveFinalBulletText)),
    ...normalizedTailoredViews.projects.flatMap((p) => [
      ...p.technologies,
      ...p.bullets.map((b) => b.text),
    ]),
    ...(rp?.projects || []).flatMap((p) => p.technologies || []),
    ...(rp?.education || []).map((e) => `${e.degree} ${e.field || ""} ${e.details || ""}`),
  ]
    .join(" \n ")
    .toLowerCase();

  const containsKeyword = (corpus: string, kw: string) => {
    const k = kw.toLowerCase();
    const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[^a-z0-9_])${escaped}(?:$|[^a-z0-9_])`, "i").test(corpus);
  };

  const matched: string[] = [];
  const addedByTailoring: string[] = [];
  const stillMissing: string[] = [];

  for (const kw of uniqueKeywords) {
    const inOrig = containsKeyword(originalCorpus, kw);
    const inTail = containsKeyword(tailoredCorpus, kw);
    if (inOrig && inTail) {
      matched.push(kw);
    } else if (!inOrig && inTail) {
      addedByTailoring.push(kw);
    } else if (!inTail) {
      stillMissing.push(kw);
    }
  }

  // Also include criticalMissingRequirements explicitly if not caught above
  for (const missing of scoreTailored?.criticalMissingRequirements || []) {
    const clean = cleanPdfText(missing);
    if (clean && !stillMissing.some((s) => s.toLowerCase() === clean.toLowerCase())) {
      stillMissing.push(clean);
    }
  }

  return { matched, addedByTailoring, stillMissing };
}

const SUMMARY_CLAIM_CATALOG: Array<{ term: string; pattern: RegExp; synonyms: string[] }> = [
  { term: "regression", pattern: /\bregression\b/i, synonyms: ["regression", "linear regression", "logistic regression", "regressor"] },
  { term: "classification", pattern: /\bclassification\b/i, synonyms: ["classification", "classifier", "classify", "naive bayes", "roc-auc"] },
  { term: "clustering", pattern: /\bclustering\b/i, synonyms: ["clustering", "clusters", "cluster", "k-means", "dbscan", "unsupervised"] },
  { term: "time series modeling", pattern: /\btime[- ]series(?:\s+modeling|\s+forecasting)?\b/i, synonyms: ["time series", "time-series", "arima", "prophet", "forecasting", "lstm"] },
  { term: "deep learning", pattern: /\bdeep learning\b/i, synonyms: ["deep learning", "cnn", "rnn", "transformer", "transformers", "pytorch", "tensorflow", "neural"] },
  { term: "NLP", pattern: /\b(?:nlp|natural language processing)\b/i, synonyms: ["nlp", "natural language", "bert", "spacy", "llm", "transformers"] },
  { term: "computer vision", pattern: /\bcomputer vision\b/i, synonyms: ["computer vision", "opencv", "yolo", "cnn", "image segmentation"] },
  { term: "Python", pattern: /\bpython\b/i, synonyms: ["python"] },
  { term: "SQL", pattern: /\bsql\b/i, synonyms: ["sql", "postgresql", "mysql", "sqlite"] },
  { term: "TypeScript", pattern: /\btypescript\b/i, synonyms: ["typescript"] },
  { term: "FastAPI", pattern: /\bfastapi\b/i, synonyms: ["fastapi"] },
  { term: "Next.js", pattern: /\bnext\.?js\b/i, synonyms: ["next.js", "nextjs"] },
  { term: "PostgreSQL", pattern: /\bpostgre(?:s|sql)\b/i, synonyms: ["postgresql", "postgres"] },
  { term: "PyTorch", pattern: /\bpytorch\b/i, synonyms: ["pytorch"] },
  { term: "TensorFlow", pattern: /\btensorflow\b/i, synonyms: ["tensorflow"] },
  { term: "Docker", pattern: /\bdocker\b/i, synonyms: ["docker"] },
  { term: "Kubernetes", pattern: /\bkubernetes\b/i, synonyms: ["kubernetes", "k8s"] },
  { term: "NumPy", pattern: /\bnumpy\b/i, synonyms: ["numpy"] },
  { term: "Pandas", pattern: /\bpandas\b/i, synonyms: ["pandas"] },
  { term: "Scikit-learn", pattern: /\bscikit-?learn\b/i, synonyms: ["scikit-learn", "sklearn"] },
  { term: "Llama 3.3", pattern: /\bllama\s*3\.?3?\b/i, synonyms: ["llama 3.3", "llama", "groq"] },
  { term: "AWS", pattern: /\baws\b/i, synonyms: ["aws", "amazon web services"] },
];

/**
 * Checks whether the Professional Summary mentions technical skills or modeling
 * methods that appear nowhere in Skills or project/experience bullets (Spec C #7).
 */
export function findUnverifiedSummaryClaims(params: {
  summary: string;
  skills: string[];
  bullets: string[];
  technologies?: string[];
  educationDetails?: string[];
}): SummaryClaimWarning[] {
  const summary = cleanPdfText(params.summary);
  if (!summary) return [];

  const evidenceCorpus = [
    ...(params.skills || []),
    ...(params.bullets || []),
    ...(params.technologies || []),
    ...(params.educationDetails || []),
  ]
    .join(" \n ")
    .toLowerCase();

  const warnings: SummaryClaimWarning[] = [];
  for (const entry of SUMMARY_CLAIM_CATALOG) {
    if (!entry.pattern.test(summary)) continue;
    const isEvidenced = entry.synonyms.some((syn) => {
      const escaped = syn.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(?:^|[^a-z0-9_])${escaped}(?:$|[^a-z0-9_])`, "i").test(evidenceCorpus);
    });
    if (!isEvidenced) {
      warnings.push({
        term: entry.term,
        reason: `"${entry.term}" is stated in Professional Summary but does not appear in your Skills or bullets.`,
      });
    }
  }
  return warnings;
}

export function normalizeImportanceLabel(val: string | undefined): "High" | "Medium" | "Low" {
  const low = cleanPdfText(val).toLowerCase();
  if (low === "high") return "High";
  if (low === "low") return "Low";
  return "Medium";
}

export function normalizeConfidenceLabel(val: string | undefined): "High" | "Medium" | "Low" {
  const low = cleanPdfText(val).toLowerCase();
  if (low === "high") return "High";
  if (low === "low") return "Low";
  return "Medium";
}

export function buildGapEvidenceDisplay(gap: PdfResumeGap): {
  skill: string;
  importance: "High" | "Medium" | "Low";
  jdEvidence: string;
  resumeEvidence: string;
  safe: boolean;
  safeLabel: string;
} {
  const safe = Boolean(gap.canSafelyAdd);
  return {
    skill: cleanPdfText(gap.name) || "Unspecified",
    importance: normalizeImportanceLabel(gap.importance),
    jdEvidence: cleanPdfText(gap.jdEvidence) || "Requested in job description",
    resumeEvidence: cleanPdfText(gap.resumeEvidence) || "Not found in resume",
    safe,
    safeLabel: safe ? "Yes — Safe" : "No — Do not add unless true",
  };
}
