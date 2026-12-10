/**
 * services/tailoring/lib/pdf-server.ts
 *
 * Server-side PDF generation for Tailored Resume and Comparison.
 * Implements Step 3.6 of Tailoring Specification.
 */

import React from "react";
import fs from "fs";
import path from "path";
import type { TailoringRun } from "@/types";

// In-memory cache for fast file serving
const _PDF_BUFFER_CACHE = new Map<string, { buffer: Buffer; contentType: string }>();

export const RUN_ID_REGEX = /^run_[a-f0-9]+$/i;
export const ALLOWED_EXPORT_FILENAMES = new Set([
  "tailored-resume.pdf",
  "comparison.pdf",
  "tailoring-comparison.pdf",
]);

export function resolveExportBaseDir(): string {
  const configured = process.env.FILE_STORAGE_PATH?.trim();
  return path.resolve(configured || path.join(process.cwd(), "var", "exports"));
}

export function sanitizeContentDispositionFilename(filename: string): string {
  const base = path.basename(filename);
  const clean = base.replace(/[^a-zA-Z0-9._-]/g, "_");
  return clean || "document.pdf";
}

export function resolveSafeExportPath(
  runId: string,
  filename: string
): { baseDir: string; runDir: string; filePath: string } | null {
  if (!RUN_ID_REGEX.test(runId) || !ALLOWED_EXPORT_FILENAMES.has(filename)) {
    return null;
  }
  const baseDir = resolveExportBaseDir();
  const runDir = path.resolve(baseDir, runId);
  const filePath = path.resolve(runDir, filename);
  if (!filePath.startsWith(baseDir + path.sep)) {
    return null;
  }
  return { baseDir, runDir, filePath };
}

export function getCachedPdf(runId: string, filename: string): { buffer: Buffer; contentType: string } | null {
  const safePath = resolveSafeExportPath(runId, filename);
  if (!safePath) {
    return null;
  }

  const key = `${runId}:${filename}`;
  if (_PDF_BUFFER_CACHE.has(key)) {
    return _PDF_BUFFER_CACHE.get(key)!;
  }

  // Check filesystem outside public/
  if (fs.existsSync(safePath.filePath)) {
    const buffer = fs.readFileSync(safePath.filePath);
    return { buffer, contentType: "application/pdf" };
  }

  return null;
}

export function cachePdf(runId: string, filename: string, buffer: Buffer): void {
  const safePath = resolveSafeExportPath(runId, filename);
  if (!safePath) {
    return;
  }

  const key = `${runId}:${filename}`;
  _PDF_BUFFER_CACHE.set(key, { buffer, contentType: "application/pdf" });

  try {
    if (!fs.existsSync(safePath.runDir)) {
      fs.mkdirSync(safePath.runDir, { recursive: true });
    }
    fs.writeFileSync(safePath.filePath, buffer);
  } catch (err) {
    console.warn(`[pdf-server] Warning: could not write PDF to disk for run ${runId}:`, err);
  }
}

function toPdfAscii(text: string): string {
  return String(text || "")
    .replace(/[•·]/g, "-")
    .replace(/[—–]/g, "-")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[()\\]/g, "")
    .replace(/[^\x20-\x7E]/g, " ");
}

/**
 * Multi-page PDF-1.4 fallback generator that preserves full resume & comparison content
 * when @react-pdf/renderer is unavailable in headless/CLI Node runtimes.
 */
function createMinimalPdfBuffer(
  title: string,
  sections: Array<{ heading?: string; items: string[] }>
): Buffer {
  const lines: string[] = [];
  for (const sec of sections) {
    if (sec.heading) {
      lines.push("");
      lines.push(`--- ${sec.heading.toUpperCase()} ---`);
    }
    for (const item of sec.items) {
      const clean = item.trim();
      if (!clean) {
        lines.push("");
        continue;
      }
      if (clean.length > 84) {
        const words = clean.split(/\s+/);
        let cur = "";
        for (const w of words) {
          if ((cur + " " + w).trim().length > 84) {
            lines.push(cur.trim());
            cur = "  " + w;
          } else {
            cur = (cur + " " + w).trim();
          }
        }
        if (cur.trim()) lines.push(cur.trim());
      } else {
        lines.push(clean);
      }
    }
  }

  const safeLines = lines.map(toPdfAscii);
  const maxLinesPerPage = 46;
  const linePages: string[][] = [];
  for (let i = 0; i < Math.max(1, safeLines.length); i += maxLinesPerPage) {
    linePages.push(safeLines.slice(i, i + maxLinesPerPage));
  }

  const objects: string[] = [];
  const pageObjNums: number[] = [];
  let nextObjNum = 5;

  for (let pIdx = 0; pIdx < linePages.length; pIdx++) {
    const pLines = linePages[pIdx];
    const pageTitle = pIdx === 0 ? toPdfAscii(title) : `${toPdfAscii(title)} (cont.)`;
    const streamContent = [
      "BT",
      "/F2 14 Tf",
      "50 750 Td",
      `(${pageTitle}) Tj`,
      "/F1 9 Tf",
      "0 -20 Td",
      ...pLines.map((l) => {
        if (!l) return "0 -10 Td () Tj";
        const isHeading = l.startsWith("---");
        const font = isHeading ? "/F2 10 Tf\n" : "/F1 9 Tf\n";
        return `${font}0 -14 Td (${l.slice(0, 90)}) Tj`;
      }),
      "ET",
    ].join("\n");

    const pageObjNum = nextObjNum++;
    const contentObjNum = nextObjNum++;
    pageObjNums.push(pageObjNum);

    objects[pageObjNum] = `${pageObjNum} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjNum} 0 R >> endobj\n`;
    objects[contentObjNum] = `${contentObjNum} 0 obj << /Length ${Buffer.byteLength(streamContent, "utf8")} >>\nstream\n${streamContent}\nendstream\nendobj\n`;
  }

  objects[1] = "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n";
  objects[2] = `2 0 obj << /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pageObjNums.length} >> endobj\n`;
  objects[3] = "3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n";
  objects[4] = "4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj\n";

  const header = "%PDF-1.4\n";
  let body = "";
  const offsets: number[] = [];
  let cursor = Buffer.byteLength(header, "utf8");

  for (let i = 1; i < nextObjNum; i++) {
    offsets[i] = cursor;
    const objStr = objects[i];
    body += objStr;
    cursor += Buffer.byteLength(objStr, "utf8");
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
    String(xrefOffset),
    "%%EOF",
  ].join("\n");

  return Buffer.from(header + body + xref, "utf8");
}

function buildTailoredFallbackPdf(run: TailoringRun): Buffer {
  const rp = run.resumeProfile;
  const tr = run.tailoredResume;
  const contact = rp?.contact || { name: "Candidate", email: "" };
  const contactLine = [contact.email, contact.phone, contact.location, contact.linkedin, contact.github]
    .filter(Boolean)
    .join(" | ");

  const projects = rp?.projects || [];
  const projectNames = new Set(projects.map((p) => p.name.toLowerCase()));
  const isProject = (e: { company: string; title: string }) =>
    e.title.toLowerCase() === "project" || projectNames.has(e.company.toLowerCase());

  const workEntries = (tr?.tailoredExperience || []).filter((e) => !isProject(e));
  const projectEntries = (tr?.tailoredExperience || []).filter((e) => isProject(e));
  const projectMap = new Map(projectEntries.map((e) => [e.company.toLowerCase(), e]));

  const sections: Array<{ heading?: string; items: string[] }> = [];
  if (contactLine) {
    sections.push({ items: [contactLine] });
  }
  if (tr?.tailoredSummary) {
    sections.push({ heading: "Summary", items: [tr.tailoredSummary] });
  }
  if (tr?.tailoredSkills && tr.tailoredSkills.length > 0) {
    sections.push({ heading: "Skills", items: [tr.tailoredSkills.slice(0, 30).join(" - ")] });
  }
  if (workEntries.length > 0) {
    const items: string[] = [];
    for (const exp of workEntries) {
      const orig = rp?.experience?.find((e) => e.company === exp.company && e.title === exp.title);
      const dates = orig && (orig.startDate || orig.endDate)
        ? ` (${[orig.startDate, orig.endDate].filter(Boolean).join(" - ")})`
        : "";
      items.push(`${exp.title} - ${exp.company}${dates}`);
      for (const b of exp.bullets || []) {
        items.push(`- ${b.confirmed === false ? b.original : b.tailored}`);
      }
      items.push("");
    }
    sections.push({ heading: "Experience", items });
  }
  if (projects.length > 0 || projectEntries.length > 0) {
    const items: string[] = [];
    const list = projects.length > 0 ? projects : projectEntries.map((pe) => ({ name: pe.company, description: "", bullets: [], technologies: [] }));
    for (const p of list) {
      const matched = projectMap.get(p.name.toLowerCase());
      const bullets = matched
        ? matched.bullets.map((b) => (b.confirmed === false ? b.original : b.tailored))
        : p.bullets;
      items.push(p.description && !/^https?:/i.test(p.description) ? `${p.name} (${p.description})` : p.name);
      for (const b of bullets || []) {
        items.push(`- ${b}`);
      }
      items.push("");
    }
    sections.push({ heading: "Projects", items });
  }
  if (rp?.education && rp.education.length > 0) {
    sections.push({
      heading: "Education",
      items: rp.education.map(
        (ed) => `${ed.degree}${ed.field ? ` (${ed.field})` : ""} - ${ed.institution}${ed.graduationDate ? ` | ${ed.graduationDate}` : ""}`
      ),
    });
  }
  if (rp?.certifications && rp.certifications.length > 0) {
    sections.push({ heading: "Certifications", items: [rp.certifications.join(" - ")] });
  }

  return createMinimalPdfBuffer(contact.name || "Tailored Resume", sections);
}

function buildComparisonFallbackPdf(run: TailoringRun): Buffer {
  const orig = run.originalScore?.overallScore ?? 0;
  const tail = run.tailoredScore?.overallScore ?? 0;
  const delta = tail - orig;
  const sections: Array<{ heading?: string; items: string[] }> = [
    {
      heading: "Match Score Comparison",
      items: [
        `Role: ${run.jdProfile?.jobTitle || "Role"} at ${run.jdProfile?.company || "Company"}`,
        `Original Score: ${orig}% -> Tailored Score: ${tail}% (${delta >= 0 ? `+${delta}` : delta}%)`,
        ...(delta < 0 ? ["Note: Tailoring did not improve match score."] : []),
      ],
    },
    {
      heading: "Rewritten Bullets",
      items: (run.tailoredResume?.tailoredExperience || []).flatMap((e) =>
        e.bullets.flatMap((b) => [
          `[Original]  ${b.original}`,
          `[Tailored]  ${b.confirmed === false ? b.original : b.tailored}`,
          "",
        ])
      ),
    },
  ];
  const gaps = (run.gaps || []).filter((g) => g.importance === "high" || g.importance === "medium").slice(0, 8);
  if (gaps.length > 0) {
    sections.push({
      heading: "Identified Gaps (Not Fabricated)",
      items: gaps.map((g) => `- ${g.name} (${g.importance}): ${g.suggestedAction}`),
    });
  }
  return createMinimalPdfBuffer(`Resume Comparison - ${run.jdProfile?.company || "Role"}`, sections);
}

export async function generateServerPdfs(
  runId: string,
  run: TailoringRun
): Promise<{ tailored_pdf_url: string; comparison_pdf_url: string }> {
  let tailoredBuffer: Buffer;
  let comparisonBuffer: Buffer;

  try {
    const { renderToBuffer } = await import("@react-pdf/renderer");
    const { default: TailoredResumePDF } = await import("@/components/pdf/TailoredResumePDF");
    const { default: ComparisonPDF } = await import("@/components/pdf/ComparisonPDF");

    // 1. Render Tailored Resume PDF
    try {
      const tailoredElement = React.createElement(TailoredResumePDF, { run }) as React.ReactElement;
      tailoredBuffer = (await renderToBuffer(tailoredElement)) as unknown as Buffer;
    } catch (renderErr) {
      console.warn("[pdf-server] renderToBuffer tailored resume fallback:", renderErr);
      tailoredBuffer = buildTailoredFallbackPdf(run);
    }

    // 2. Render Comparison PDF
    try {
      const comparisonElement = React.createElement(ComparisonPDF, { run }) as React.ReactElement;
      comparisonBuffer = (await renderToBuffer(comparisonElement)) as unknown as Buffer;
    } catch (renderErr) {
      console.warn("[pdf-server] renderToBuffer comparison fallback:", renderErr);
      comparisonBuffer = buildComparisonFallbackPdf(run);
    }
  } catch (err) {
    console.warn("[pdf-server] @react-pdf/renderer not available; using fallback generator:", err);
    tailoredBuffer = buildTailoredFallbackPdf(run);
    comparisonBuffer = buildComparisonFallbackPdf(run);
  }

  cachePdf(runId, "tailored-resume.pdf", tailoredBuffer);
  cachePdf(runId, "comparison.pdf", comparisonBuffer);
  cachePdf(runId, "tailoring-comparison.pdf", comparisonBuffer);

  return {
    tailored_pdf_url: `/v1/tailor-runs/${runId}/files/tailored-resume.pdf`,
    comparison_pdf_url: `/v1/tailor-runs/${runId}/files/comparison.pdf`,
  };
}
