import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import pdfParse from "pdf-parse";
import {
  buildExportFilename,
  cleanPdfText,
  findUnverifiedSummaryClaims,
  renderComparisonPdfBuffer,
  renderTailoredResumePdfBuffer,
  resolveFinalBulletText,
  type PdfTailoringRun,
} from "@copilot/pdf";
import {
  generateComparisonPdfFromRun,
  generateTailoredPdfFromRun,
} from "../../../apps/web/lib/pdf-generator.js";
import {
  HARSH_UPDATED_RESUME_FIXTURE,
  HARSH_ZOMATO_FIXTURE,
} from "./fixtures/harsh-resume.fixture.js";
import { heuristicParseResume } from "../lib/orchestrator.js";

const __dirname = path.dirname(new URL(import.meta.url).pathname);
const SAMPLES_DIR = path.resolve(__dirname, "samples");
const SNAPSHOTS_DIR = path.resolve(__dirname, "snapshots");
const SWIFT_RASTERIZER = path.resolve(__dirname, "helpers/pdf-to-png.swift");

async function extractPdfPerPage(buffer: Buffer): Promise<{
  numpages: number;
  text: string;
  pages: string[];
  footerYByPage: Array<number[]>;
  info: any;
}> {
  const defaultParsed = await pdfParse(buffer);
  const pages: string[] = [];
  const footerYByPage: Array<number[]> = [];
  await pdfParse(buffer, {
    pagerender: async (pageData: any) => {
      const textContent = await pageData.getTextContent();
      let lastY: number | undefined;
      let pageOut = "";
      const footerYs: number[] = [];
      for (const item of textContent.items) {
        const y = item.transform?.[5];
        const str = item.str || "";
        if (str.includes("Review copy") || /^Page \d+ of \d+$/.test(str)) {
          if (typeof y === "number") footerYs.push(y);
        }
        if (lastY !== undefined && y !== undefined && Math.abs(lastY - y) > 2) {
          pageOut += "\n";
        }
        pageOut += str;
        lastY = y;
      }
      pages.push(pageOut.replace(/\s+/g, " ").trim());
      footerYByPage.push(footerYs);
      return pageOut;
    },
  });
  return {
    numpages: defaultParsed.numpages,
    text: defaultParsed.text,
    pages,
    footerYByPage,
    info: defaultParsed.info,
  };
}

function assertNoBadGlyphs(text: string, label: string) {
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const isPua = cp >= 0xe000 && cp <= 0xf8ff;
    const isReplacement = cp === 0xfffd;
    assert.ok(
      !isPua && !isReplacement,
      `${label}: Forbidden private-use or replacement glyph U+${cp.toString(16).toUpperCase()} found`
    );
  }
}

function assertSourceSans3FontsEmbedded(
  buffer: Buffer,
  label: string,
  requireItalic = true
) {
  const latin1 = buffer.toString("latin1");
  // Check actual SourceSans3 Type0/CIDFontType2 descriptors have FontFile2 streams
  assert.ok(
    latin1.includes("SourceSans3-Regular"),
    `${label}: Expected embedded SourceSans3-Regular font`
  );
  assert.ok(
    latin1.includes("SourceSans3-Bold"),
    `${label}: Expected embedded SourceSans3-Bold font`
  );
  if (requireItalic) {
    assert.ok(
      latin1.includes("SourceSans3-It"),
      `${label}: Expected embedded SourceSans3-It font`
    );
  }
  assert.ok(
    latin1.includes("/FontFile2"),
    `${label}: Expected embedded TrueType /FontFile2 stream`
  );
}

test("Part D (1-5, 8) + Sample Output: Updated Harsh Yadav fixture passes all Tailored ATS checks & Comparison checks", async () => {
  fs.mkdirSync(SAMPLES_DIR, { recursive: true });
  fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true });

  const tailoredBuf = await renderTailoredResumePdfBuffer(HARSH_UPDATED_RESUME_FIXTURE);
  const comparisonBuf = await renderComparisonPdfBuffer(HARSH_UPDATED_RESUME_FIXTURE);

  // Save deliverables
  fs.writeFileSync(path.join(SAMPLES_DIR, "tailored.pdf"), tailoredBuf);
  fs.writeFileSync(path.join(SAMPLES_DIR, "comparison.pdf"), comparisonBuf);

  // Check A5 filename convention
  assert.equal(
    buildExportFilename("Harsh Yadav", "ML Intern", "tailored"),
    "Harsh_Yadav_ML_Intern.pdf"
  );
  assert.equal(
    buildExportFilename("Harsh Yadav", "ML Intern", "comparison"),
    "Harsh_Yadav_ML_Intern_Comparison.pdf"
  );

  // 1. One page check (exact 1 page)
  const parsedTailored = await extractPdfPerPage(tailoredBuf);
  assert.equal(parsedTailored.numpages, 1, `Tailored resume must be 1 page, got ${parsedTailored.numpages}`);

  // 2. Text extraction: reading order, exact tokens, no PUA/FFFD, contact info as plain text
  const flatTailoredText = parsedTailored.text;
  assertNoBadGlyphs(flatTailoredText, "Updated Tailored PDF");

  const orderMarkers = [
    "Harsh Yadav",
    "ML Intern",
    "harshyadavjpr1206@gmail.com | 9588025235 | Jaipur, India | linkedin.com/in/harshyadav-ml | github.com/harshyadav-ml",
    "PROFESSIONAL SUMMARY",
    "EDUCATION",
    "SKILLS",
    "PROJECTS",
  ];
  let lastIdx = -1;
  for (const marker of orderMarkers) {
    const idx = flatTailoredText.indexOf(marker);
    assert.ok(idx > lastIdx, `Expected '${marker}' in order after index ${lastIdx}, found ${idx}`);
    lastIdx = idx;
  }

  // Exact tokens from updated fixture + no hyphenation split
  for (const token of ["Scikit-learn", "ROC-AUC", "91.3%", "0.93", "5,000+", "GitHub", "Notebook"]) {
    assert.ok(
      flatTailoredText.includes(token),
      `Tailored PDF must contain exact token '${token}'`
    );
  }
  assert.ok(!flatTailoredText.includes("Technical Skills"), "Redundant 'Technical Skills' heading must not appear");
  assert.ok(
    !flatTailoredText.includes("https://colab.research.google.com/drive/1LkL19"),
    "Long raw Colab URL must not appear as visible bullet text"
  );
  assert.ok(
    flatTailoredText.includes("Aug 2023 – Jun 2027") && flatTailoredText.includes("Aug 2026 – Present"),
    "Dates must be formatted uniformly as 'Mon YYYY – Mon YYYY' / 'Present'"
  );
  assert.ok(
    flatTailoredText.includes("Ajmer, Rajasthan"),
    "Education location must be preserved cleanly"
  );

  // Check Project reading order: title -> date -> bullets (dates must appear BEFORE bullets)
  const titleIdx = flatTailoredText.indexOf("Hearing Test Result Classification using Machine Learning");
  const dateIdx = flatTailoredText.indexOf("Feb 2026 – Mar 2026", titleIdx);
  const bullet1Idx = flatTailoredText.indexOf("hearing-test records", titleIdx);
  assert.ok(titleIdx >= 0 && dateIdx > titleIdx && bullet1Idx > dateIdx, "Project date must extract right after title before bullets");

  // 3. Zero Images / XObjects of type Image in Tailored Resume PDF
  const rawTailored = tailoredBuf.toString("latin1");
  assert.ok(
    !/\/Subtype\s*\/Image\b/.test(rawTailored),
    "Tailored resume PDF must contain zero Image XObjects"
  );

  // 4. Fonts are embedded
  assertSourceSans3FontsEmbedded(tailoredBuf, "Updated Tailored PDF", true);
  assertSourceSans3FontsEmbedded(comparisonBuf, "Updated Comparison PDF", false);

  // 5. PDF metadata Title, Author, and Subject
  assert.equal(parsedTailored.info?.Title, "Harsh Yadav - Resume");
  assert.equal(parsedTailored.info?.Author, "Harsh Yadav");
  assert.equal(parsedTailored.info?.Subject, "ML Intern");

  // 6. Comparison PDF structure, legend, score, footer, page numbers, no split rows
  const parsedComparison = await extractPdfPerPage(comparisonBuf);
  assert.ok(parsedComparison.numpages >= 2, `Comparison fixture should span multiple pages to verify row split protection, got ${parsedComparison.numpages}`);
  const compText = parsedComparison.text;
  assertNoBadGlyphs(compText, "Comparison PDF");
  const compNorm = compText.replace(/\s+/g, " ");
  for (const required of [
    "Resume Comparison",
    "Original",
    "Tailored",
    "58 → 74",
    "Estimate (±10)",
    "LEGEND",
    "Review copy. Not for submission.",
    "Do not add unless true",
    "Confidence: High",
    "Decision: Accepted",
    "Decision: Edited",
    "Decision: Reverted",
    "Verify: production framing on student project",
    "Unchanged",
    "KEYWORDS COVERAGE",
    "Matched",
    "Added by tailoring",
    "Still missing",
  ]) {
    assert.ok(compNorm.includes(required), `Comparison PDF missing '${required}'`);
  }

  for (let p = 0; p < parsedComparison.numpages; p++) {
    assert.ok(
      parsedComparison.pages[p].includes("Review copy. Not for submission."),
      `Comparison page ${p + 1} missing footer disclaimer`
    );
    assert.ok(
      parsedComparison.pages[p].includes(`Page ${p + 1} of ${parsedComparison.numpages}`),
      `Comparison page ${p + 1} missing page number`
    );
    const ys = parsedComparison.footerYByPage[p] || [];
    assert.ok(ys.length >= 2, `Comparison page ${p + 1} missing rendered footer coordinates`);
    for (const y of ys) {
      assert.ok(y >= 10 && y <= 45, `Comparison page ${p + 1} footer Y=${y} outside visible bottom margin`);
    }
  }

  // Verify NO bullet row splits across pages (every bullet's original & Confidence line land on same page)
  for (const exp of HARSH_UPDATED_RESUME_FIXTURE.tailoredResume!.tailoredExperience!) {
    for (const b of exp.bullets) {
      const origSnippet = b.original.slice(0, 40);
      const finalSnippet = resolveFinalBulletText(b).slice(0, 40);
      const matchingPages = parsedComparison.pages.filter(
        (pg) => pg.includes(origSnippet) && pg.includes(finalSnippet)
      );
      assert.equal(
        matchingPages.length,
        1,
        `Bullet row '${origSnippet}...' must live cleanly on 1 single page, found across ${matchingPages.length}`
      );
    }
  }

  // 7. Visual PNG snapshot baseline on page 1 (macOS PDFKit offline rasterizer)
  if (process.platform === "darwin" && fs.existsSync(SWIFT_RASTERIZER)) {
    const tailoredPng = path.join(SNAPSHOTS_DIR, "tailored.page1.png");
    const comparisonPng = path.join(SNAPSHOTS_DIR, "comparison.page1.png");
    execFileSync("swift", [SWIFT_RASTERIZER, path.join(SAMPLES_DIR, "tailored.pdf"), tailoredPng]);
    execFileSync("swift", [SWIFT_RASTERIZER, path.join(SAMPLES_DIR, "comparison.pdf"), comparisonPng]);
    assert.ok(fs.statSync(tailoredPng).size > 10_000, "tailored.page1.png baseline should be non-empty");
    assert.ok(fs.statSync(comparisonPng).size > 10_000, "comparison.page1.png baseline should be non-empty");
  }

  // 8. Truthfulness check: every confirmed/reverted bullet appears verbatim in Tailored PDF
  const normalizedExtracted = flatTailoredText.replace(/\s+/g, " ");
  for (const exp of HARSH_UPDATED_RESUME_FIXTURE.tailoredResume!.tailoredExperience!) {
    for (const b of exp.bullets) {
      const expected = resolveFinalBulletText(b);
      if (b.confirmed === false) {
        assert.equal(expected, cleanPdfText(b.original), "Reverted bullet must equal original");
      }
      assert.ok(
        normalizedExtracted.includes(expected),
        `Truthfulness violation: tailored PDF missing exact confirmed bullet '${expected}'`
      );
    }
  }
});

test("Part D (#2 & #7) + Part C: Original Harsh Zomato fixture preserves 51,000+ & flags unverified summary skills", async () => {
  const tailoredZomatoBuf = await renderTailoredResumePdfBuffer(HARSH_ZOMATO_FIXTURE);
  const parsed = await extractPdfPerPage(tailoredZomatoBuf);

  assert.equal(parsed.numpages, 1, "Zomato fixture must fit on 1 page");
  assertNoBadGlyphs(parsed.text, "Zomato Tailored PDF");

  for (const token of ["Scikit-learn", "ROC-AUC", "91.3%", "0.93", "51,000+", "Notebook"]) {
    assert.ok(parsed.text.includes(token), `Zomato fixture must contain exact token '${token}'`);
  }
  assert.ok(!parsed.text.includes("Technical Skills"), "Must drop redundant Technical Skills sub-heading");
  assert.ok(
    !parsed.text.includes("https://colab.research.google.com"),
    "Must replace raw Colab URLs with 'Notebook' hyperlink label"
  );

  // Part C #7: Summary verification warning must catch un-evidenced "regression" and "time series modeling"
  const warningsV1 = findUnverifiedSummaryClaims({
    summary: HARSH_ZOMATO_FIXTURE.tailoredResume!.tailoredSummary!,
    skills: HARSH_ZOMATO_FIXTURE.resumeProfile!.skills!,
    bullets: HARSH_ZOMATO_FIXTURE.resumeProfile!.projects!.flatMap((p) => p.bullets),
  });
  const flaggedTerms = warningsV1.map((w) => w.term);
  assert.ok(flaggedTerms.includes("regression"), "Should warn about 'regression' missing from Skills/bullets");
  assert.ok(
    flaggedTerms.includes("time series modeling"),
    "Should warn about 'time series modeling' missing from Skills/bullets"
  );

  // Updated resume (v2) should have zero false-positive unverified warnings
  const warningsV2 = findUnverifiedSummaryClaims({
    summary: HARSH_UPDATED_RESUME_FIXTURE.tailoredResume!.tailoredSummary!,
    skills: HARSH_UPDATED_RESUME_FIXTURE.resumeProfile!.skills!,
    bullets: HARSH_UPDATED_RESUME_FIXTURE.resumeProfile!.projects!.flatMap((p) => p.bullets),
  });
  assert.equal(warningsV2.length, 0, "Updated resume summary is grounded and should raise 0 warnings");
});

test("Part A2 Overflow Cascade: Multi-project oversized resume tightens/trims strictly to 1 page", async () => {
  const hugeRun: PdfTailoringRun = structuredClone(HARSH_UPDATED_RESUME_FIXTURE);
  hugeRun.resumeProfile!.projects!.push({
    name: "Extra Distributed Telemetry Platform",
    dates: "01/2025 – 04/2025",
    technologies: ["Python", "Docker"],
    bullets: [
      "Built high-throughput telemetry aggregator collecting metrics across 40 microservices cleanly.",
      "Implemented retry backoff queues and structured JSON logging for distributed worker processes.",
      "Created local integration suite simulating transient broker failures and dead-letter recovery.",
    ],
  });
  hugeRun.tailoredResume!.tailoredExperience!.push({
    company: "Extra Distributed Telemetry Platform",
    title: "Project",
    bullets: hugeRun.resumeProfile!.projects![2].bullets.map((b) => ({
      original: b,
      tailored: b,
      confirmed: true,
    })),
  });

  const buf = await renderTailoredResumePdfBuffer(hugeRun);
  const parsed = await extractPdfPerPage(buf);
  assert.equal(parsed.numpages, 1, "Overflow fit cascade must still produce exactly 1 page");
});

test("apps/web & services/tailoring Parity + heuristicParseResume preserves updated resume structure", async () => {
  // 1. Verify apps/web produces identical page count, metadata, and extracted text as services/tailoring
  const webTailored = await generateTailoredPdfFromRun(HARSH_UPDATED_RESUME_FIXTURE);
  const svcTailored = await renderTailoredResumePdfBuffer(HARSH_UPDATED_RESUME_FIXTURE);

  const webComp = await generateComparisonPdfFromRun(HARSH_UPDATED_RESUME_FIXTURE);
  const svcComp = await renderComparisonPdfBuffer(HARSH_UPDATED_RESUME_FIXTURE);

  const [pWebT, pSvcT, pWebC, pSvcC] = await Promise.all([
    extractPdfPerPage(webTailored),
    extractPdfPerPage(svcTailored),
    extractPdfPerPage(webComp),
    extractPdfPerPage(svcComp),
  ]);

  assert.equal(pWebT.text, pSvcT.text, "Gateway and Tailoring Tailored PDFs must extract identical text");
  assert.equal(pWebC.numpages, pSvcC.numpages, "Gateway and Tailoring Comparison PDFs must have same pages");
  assert.equal(pWebT.info?.Title, pSvcT.info?.Title);

  // 2. Verify heuristicParseResume cleanly extracts headline, 2 education entries, location, and 4 skillCategories
  const rawSampleText = `Harsh Yadav
AI/ML Intern Candidate
harshyadavjpr1206@gmail.com 9588025235 Jaipur, India
linkedin.com/in/harshyadav-ml github.com/harshyadav-ml
Professional Summary
B.Tech IT student (2027) seeking an AI/ML internship.
Education
Bachelor of Technology (Information Technology), Engineering College Ajmer 08/2023 – 06/2027
Ajmer, Rajasthan
Credit-Linked Program in Artificial Intelligence & Machine Learning,
Daksh Gurukul (IIT Guwahati) × Masai School
Classical ML (Ensemble Methods, SVMs, Clustering).
05/2025 – 09/2026
Skills
Technical Skills
• Languages & DB: Python, TypeScript, SQL, PostgreSQL, C/C++
• AI & ML: Scikit-learn, NumPy, Pandas, Groq (Llama 3.3)
• Backend & Web: FastAPI, Next.js
• Tools & DevOps: Docker, Git, Pytest
Projects
Hearing Test Result Classification using Machine Learning
• Built pipeline on 5,000+ hearing-test records achieving 91.3% test accuracy.
02/2026 – 03/2026`;

  const parsedProfile = heuristicParseResume(rawSampleText, {
    name: "Harsh Yadav",
    email: "harshyadavjpr1206@gmail.com",
  });
  assert.equal(parsedProfile.headline, "AI/ML Intern Candidate");
  assert.equal(parsedProfile.education.length, 2);
  assert.equal(parsedProfile.education[0].location, "Ajmer, Rajasthan");
  assert.equal(parsedProfile.education[1].institution, "Daksh Gurukul (IIT Guwahati) × Masai School");
  assert.equal(parsedProfile.skillCategories?.length, 4);
  assert.ok(
    !parsedProfile.skills.some((s) => s.toLowerCase() === "technical skills"),
    "Must strip redundant Technical Skills heading"
  );
});

test("@copilot/pdf edge-case guards: N/A contact, punctuation link, prose proj dates, CGPA prefix, Reverted risk", async () => {
  const {
    formatContactHref,
    extractShortLink,
    normalizeExperienceAndProjects,
  } = await import("@copilot/pdf");

  assert.equal(formatContactHref("email", "N/A"), null);
  assert.equal(formatContactHref("github", "none"), null);

  const link = extractShortLink("See https://github.com/harshyadav-ml/demo.", "project");
  assert.deepEqual(link, { label: "GitHub", url: "https://github.com/harshyadav-ml/demo" });

  const fixtureCopy = structuredClone(HARSH_UPDATED_RESUME_FIXTURE);
  fixtureCopy.resumeProfile!.education![0].gpa = "CGPA: 8.6 / 10";
  if (fixtureCopy.resumeProfile!.projects?.[0]) {
    fixtureCopy.resumeProfile!.projects[0].dates = "";
    fixtureCopy.resumeProfile!.projects[0].description =
      "Long prose description about hearing test model without dates.";
  }
  const normalized = normalizeExperienceAndProjects(fixtureCopy);
  assert.equal(normalized.projects[0]?.dates, "");

  const b0 = fixtureCopy.tailoredResume!.tailoredExperience![0].bullets[0];
  b0.reviewAction = "revert";
  b0.confirmed = false;
  b0.riskFlag = "Unverified scope expansion";

  const [tailoredBuf, comparisonBuf] = await Promise.all([
    renderTailoredResumePdfBuffer(fixtureCopy),
    renderComparisonPdfBuffer(fixtureCopy),
  ]);
  const [tailoredParsed, compParsed] = await Promise.all([
    extractPdfPerPage(tailoredBuf),
    extractPdfPerPage(comparisonBuf),
  ]);

  assert.ok(!tailoredParsed.text.includes("CGPA: CGPA:"), "Must not double-prefix CGPA");
  assert.ok(tailoredParsed.text.includes("CGPA: 8.6 / 10"));
  const normalizedCompText = compParsed.text.replace(/\s+/g, " ");
  assert.ok(normalizedCompText.includes("Reverted to original text by user."));
  assert.ok(!normalizedCompText.includes("Unverified scope expansion"));
});
