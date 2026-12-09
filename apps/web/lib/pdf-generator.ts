/**
 * apps/web/lib/pdf-generator.ts
 *
 * Executive, ATS-clean PDF-1.4 document builder for Tailored Resume and
 * Resume Comparison Reports. Uses exact absolute coordinates, vector divider
 * rules, right-aligned date columns, hanging-indent bullets, and multi-page pagination
 * with zero native binary dependencies.
 */

export interface TailoredResumeData {
  candidateName?: string;
  candidateEmail?: string;
  candidatePhone?: string;
  candidateLocation?: string;
  candidateLinkedin?: string;
  candidateGithub?: string;
  jobTitle?: string;
  company?: string;
  matchScore?: number;
  summary?: string;
  skills?: string[];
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
    gpa?: string;
  }>;
}

export interface ComparisonResumeData {
  jobTitle?: string;
  company?: string;
  originalScore?: number;
  tailoredScore?: number;
  comparisons?: Array<{
    original: string;
    tailored: string;
    reason?: string;
  }>;
  gaps?: Array<{
    name: string;
    importance?: string;
    suggestedAction?: string;
  }>;
}

function toPdfSafeAscii(text: string): string {
  return String(text || "")
    .replace(/[•·]/g, "-")
    .replace(/[\u2010-\u2015\u2212—–]/g, "-")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapePdfLiteral(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function wrapText(text: string, maxChars: number): string[] {
  const clean = toPdfSafeAscii(text);
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];
  const words = clean.split(" ");
  const out: string[] = [];
  let current = "";
  for (const w of words) {
    if ((current + " " + w).trim().length > maxChars) {
      if (current.trim()) out.push(current.trim());
      current = w;
    } else {
      current = (current + " " + w).trim();
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

class PdfPageCanvas {
  private pages: string[][] = [[]];
  private y = 748;
  private readonly marginL = 46;
  private readonly marginR = 566;
  private readonly minY = 50;

  private cmds(): string[] {
    return this.pages[this.pages.length - 1];
  }

  private ensureSpace(needed: number) {
    if (this.y - needed < this.minY) {
      this.pages.push([]);
      this.y = 748;
    }
  }

  drawText(x: number, y: number, text: string, font: "F1" | "F2" | "F3", size: number, gray = 0.08) {
    const safe = toPdfSafeAscii(text);
    if (!safe) return;
    const escaped = escapePdfLiteral(safe);
    this.cmds().push(
      `${gray.toFixed(2)} g BT /${font} ${size} Tf 1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} Tm (${escaped}) Tj ET`
    );
  }

  drawRule(y: number, width = 0.65, gray = 0.25) {
    this.cmds().push(
      `${gray.toFixed(2)} G ${width} w ${this.marginL} ${y.toFixed(1)} m ${this.marginR} ${y.toFixed(1)} l S`
    );
  }

  addHeader(name: string, subtitleLine: string, contactParts: string[]) {
    const cleanName = toPdfSafeAscii(name) || "Candidate";
    const nameSize = cleanName.length > 32 ? 17 : 20;
    this.drawText(this.marginL, this.y, cleanName, "F2", nameSize, 0.05);
    this.y -= 15;

    if (subtitleLine) {
      this.drawText(this.marginL, this.y, subtitleLine, "F1", 10.5, 0.28);
      this.y -= 13;
    }

    const contactText = contactParts.map(toPdfSafeAscii).filter(Boolean).join("  |  ");
    if (contactText) {
      for (const line of wrapText(contactText, 92)) {
        this.drawText(this.marginL, this.y, line, "F1", 8.8, 0.25);
        this.y -= 11;
      }
    }

    this.y -= 3;
    this.drawRule(this.y, 1.0, 0.12);
    this.y -= 14;
  }

  addSectionTitle(title: string) {
    this.ensureSpace(34);
    this.y -= 5;
    this.drawText(this.marginL, this.y, title.toUpperCase(), "F2", 10, 0.08);
    this.y -= 4;
    this.drawRule(this.y, 0.65, 0.3);
    this.y -= 13;
  }

  addParagraph(text: string, size = 9.3, gray = 0.14) {
    const lines = wrapText(text, 94);
    for (const line of lines) {
      this.ensureSpace(14);
      this.drawText(this.marginL, this.y, line, "F1", size, gray);
      this.y -= 12.5;
    }
    this.y -= 2;
  }

  addEntryHeader(title: string, rightText?: string, subtitle?: string) {
    this.ensureSpace(26);
    const cleanTitle = toPdfSafeAscii(title);
    const cleanRight = toPdfSafeAscii(rightText || "");
    this.drawText(this.marginL, this.y, cleanTitle.slice(0, 68), "F2", 9.8, 0.06);

    if (cleanRight) {
      // Approximate Helvetica right alignment (~4.6pt per char at 8.8pt)
      const estWidth = cleanRight.length * 4.7;
      const rightX = Math.max(this.marginL + 260, this.marginR - estWidth);
      this.drawText(rightX, this.y, cleanRight, "F1", 8.8, 0.3);
    }
    this.y -= 12.5;

    if (subtitle) {
      for (const sLine of wrapText(subtitle, 92)) {
        this.ensureSpace(13);
        this.drawText(this.marginL, this.y, sLine, "F3", 9, 0.24);
        this.y -= 11.5;
      }
    }
  }

  addBullet(text: string) {
    const clean = toPdfSafeAscii(text);
    if (!clean) return;
    const wrapped = wrapText(clean, 89);
    for (let i = 0; i < wrapped.length; i++) {
      this.ensureSpace(13);
      if (i === 0) {
        this.drawText(this.marginL + 4, this.y, "-", "F2", 9.3, 0.12);
      }
      this.drawText(this.marginL + 14, this.y, wrapped[i], "F1", 9.2, 0.14);
      this.y -= 12;
    }
  }

  addSpacer(pts = 5) {
    this.y -= pts;
  }

  toPdfBuffer(): Buffer {
    const objects: string[] = [];
    const pageObjNums: number[] = [];
    // Objects 1..5 fixed: Catalog, Pages, F1 Helvetica, F2 Helvetica-Bold, F3 Helvetica-Oblique
    let nextObjNum = 6;

    for (const pageCmds of this.pages) {
      const streamContent = pageCmds.join("\n");
      const pageObjNum = nextObjNum++;
      const contentObjNum = nextObjNum++;
      pageObjNums.push(pageObjNum);

      objects[pageObjNum] = `${pageObjNum} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${contentObjNum} 0 R >> endobj\n`;
      objects[contentObjNum] = `${contentObjNum} 0 obj << /Length ${Buffer.byteLength(streamContent, "utf-8")} >>\nstream\n${streamContent}\nendstream\nendobj\n`;
    }

    objects[1] = "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n";
    objects[2] = `2 0 obj << /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pageObjNums.length} >> endobj\n`;
    objects[3] = "3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n";
    objects[4] = "4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj\n";
    objects[5] = "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique >> endobj\n";

    const header = "%PDF-1.4\n";
    let body = "";
    const offsets: number[] = [];
    let cursor = Buffer.byteLength(header, "utf-8");

    for (let i = 1; i < nextObjNum; i++) {
      offsets[i] = cursor;
      const objStr = objects[i];
      body += objStr;
      cursor += Buffer.byteLength(objStr, "utf-8");
    }

    const xrefOffset = cursor;
    const pad = (n: number) => String(n).padStart(10, "0");
    const xrefEntries = ["0000000000 65535 f "];
    for (let i = 1; i < nextObjNum; i++) {
      xrefEntries.push(`${pad(offsets[i])} 00000 n `);
    }

    const xref = [
      "xref",
      `0 ${nextObjNum}`,
      ...xrefEntries,
      `trailer << /Size ${nextObjNum} /Root 1 0 R >>`,
      "startxref",
      `${xrefOffset}`,
      "%%EOF",
    ].join("\n");

    return Buffer.from(header + body + xref, "utf-8");
  }
}

/**
 * Clean broken wrapped skill fragments (e.g., "Scikit-", "learn", split single words).
 */
function sanitizeSkillsList(skills: string[] = []): string[] {
  const cleaned: string[] = [];
  const lowerSet = new Set(skills.map((s) => s.trim().toLowerCase()));
  for (const raw of skills) {
    const s = raw.trim();
    if (!s || s.endsWith("-")) continue;
    const low = s.toLowerCase();
    if (low === "learn" && lowerSet.has("scikit-learn")) continue;
    if (low === "gaussian" && (lowerSet.has("gaussian naive bayes") || lowerSet.has("naive bayes"))) continue;
    if (!cleaned.some((c) => c.toLowerCase() === low)) {
      cleaned.push(s);
    }
  }
  return cleaned;
}

/**
 * Builds an executive, ATS-ready Tailored Resume PDF buffer (clean layout modeled on modern single-column resumes).
 */
export function generateTailoredResumePdf(data: TailoredResumeData): Buffer {
  const canvas = new PdfPageCanvas();

  const contactItems = [
    data.candidateEmail,
    data.candidatePhone,
    data.candidateLocation,
    data.candidateLinkedin,
    data.candidateGithub,
  ].filter((x): x is string => Boolean(x && x.trim()));

  canvas.addHeader(
    data.candidateName || "Candidate",
    data.jobTitle || "",
    contactItems
  );

  if (data.summary && data.summary.trim()) {
    canvas.addSectionTitle("Professional Summary");
    canvas.addParagraph(data.summary.trim());
  }

  if (data.education && data.education.length > 0) {
    canvas.addSectionTitle("Education");
    for (const edu of data.education) {
      const degreeLine = `${edu.degree}${edu.field ? ` (${edu.field})` : ""}`;
      const subLine = `${edu.institution}${edu.gpa ? `  |  GPA: ${edu.gpa}` : ""}`;
      canvas.addEntryHeader(degreeLine, edu.graduationDate || "", subLine);
    }
    canvas.addSpacer(2);
  }

  const cleanSkills = sanitizeSkillsList(data.skills);
  if (cleanSkills.length > 0) {
    canvas.addSectionTitle("Technical Skills");
    canvas.addParagraph(cleanSkills.slice(0, 30).join("  •  "));
  }

  if (data.experience && data.experience.length > 0) {
    canvas.addSectionTitle("Experience");
    for (const exp of data.experience) {
      canvas.addEntryHeader(exp.title || "Role", exp.dates || "", exp.company);
      for (const b of exp.bullets || []) {
        canvas.addBullet(b);
      }
      canvas.addSpacer(4);
    }
  }

  if (data.projects && data.projects.length > 0) {
    canvas.addSectionTitle("Projects");
    for (const proj of data.projects) {
      const desc = (proj.description || "").trim();
      const extractedUrl = proj.url || desc.match(/https?:\/\/\S+/i)?.[0] || "";
      const extractedDate =
        proj.dates ||
        desc.replace(extractedUrl, "").replace(/[|]/g, "").trim();

      canvas.addEntryHeader(
        proj.name,
        extractedDate,
        proj.technologies && proj.technologies.length > 0 ? proj.technologies.join(", ") : undefined
      );
      for (const b of proj.bullets || []) {
        canvas.addBullet(b);
      }
      if (extractedUrl) {
        canvas.addBullet(extractedUrl);
      }
      canvas.addSpacer(4);
    }
  }

  return canvas.toPdfBuffer();
}

/**
 * Builds a structured Resume Comparison PDF buffer showing score delta,
 * before/after bullet revisions, and unfabricated gaps.
 */
export function generateComparisonPdf(data: ComparisonResumeData): Buffer {
  const canvas = new PdfPageCanvas();
  const orig = data.originalScore ?? 0;
  const tail = data.tailoredScore ?? 0;
  const delta = tail - orig;

  canvas.addHeader(
    "The Closer - Resume Comparison Report",
    `${data.jobTitle || "Target Role"}${data.company ? ` at ${data.company}` : ""}`,
    [`Original Match: ${orig}%`, `Tailored Match: ${tail}% (${delta >= 0 ? `+${delta}` : delta}%)`]
  );

  if (delta < 0) {
    canvas.addParagraph("Note: Tailoring did not improve match score.");
  }

  if (data.comparisons && data.comparisons.length > 0) {
    canvas.addSectionTitle("Bullet Revisions (Original vs. Tailored)");
    for (let i = 0; i < data.comparisons.length; i++) {
      const c = data.comparisons[i];
      canvas.addEntryHeader(`Bullet #${i + 1}`, c.original.trim() === c.tailored.trim() ? "Unchanged" : "Tailored");
      canvas.addBullet(`Original: ${c.original}`);
      canvas.addBullet(`Tailored: ${c.tailored}`);
      if (c.reason) {
        canvas.addBullet(`Focus: ${c.reason}`);
      }
      canvas.addSpacer(3);
    }
  }

  if (data.gaps && data.gaps.length > 0) {
    canvas.addSectionTitle("Skill & Experience Gaps (Not Fabricated)");
    for (const g of data.gaps) {
      canvas.addBullet(`${g.name} (${(g.importance || "medium").toUpperCase()}): ${g.suggestedAction || ""}`);
    }
  }

  return canvas.toPdfBuffer();
}
