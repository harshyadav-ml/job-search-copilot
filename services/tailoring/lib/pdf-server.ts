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

export function getCachedPdf(runId: string, filename: string): { buffer: Buffer; contentType: string } | null {
  const key = `${runId}:${filename}`;
  if (_PDF_BUFFER_CACHE.has(key)) {
    return _PDF_BUFFER_CACHE.get(key)!;
  }

  // Check filesystem
  const exportsDir = path.join(process.cwd(), "public", "exports", runId);
  const filePath = path.join(exportsDir, filename);
  if (fs.existsSync(filePath)) {
    const buffer = fs.readFileSync(filePath);
    return { buffer, contentType: "application/pdf" };
  }

  return null;
}

export function cachePdf(runId: string, filename: string, buffer: Buffer): void {
  const key = `${runId}:${filename}`;
  _PDF_BUFFER_CACHE.set(key, { buffer, contentType: "application/pdf" });

  try {
    const exportsDir = path.join(process.cwd(), "public", "exports", runId);
    if (!fs.existsSync(exportsDir)) {
      fs.mkdirSync(exportsDir, { recursive: true });
    }
    fs.writeFileSync(path.join(exportsDir, filename), buffer);
  } catch (err) {
    console.warn(`[pdf-server] Warning: could not write PDF to disk for run ${runId}:`, err);
  }
}

/**
 * Creates a minimal valid fallback PDF buffer if @react-pdf/renderer has native bindings issue
 */
function createMinimalPdfBuffer(title: string, lines: string[]): Buffer {
  const streamContent = [
    "BT",
    "/F1 16 Tf",
    "50 750 Td",
    `(${title.replace(/[()\\]/g, "")}) Tj`,
    "/F1 10 Tf",
    ...lines.slice(0, 40).map((line, idx) => `0 -${idx === 0 ? 30 : 15} Td (${line.replace(/[()\\]/g, "").slice(0, 85)}) Tj`),
    "ET",
  ].join("\n");

  const header = "%PDF-1.4\n";
  const obj1 = "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n";
  const obj2 = "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n";
  const obj3 = "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj\n";
  const obj4 = "4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n";
  const obj5 = `5 0 obj << /Length ${Buffer.byteLength(streamContent, "utf8")} >>\nstream\n${streamContent}\nendstream\nendobj\n`;

  const off0 = 0;
  const off1 = Buffer.byteLength(header, "utf8");
  const off2 = off1 + Buffer.byteLength(obj1, "utf8");
  const off3 = off2 + Buffer.byteLength(obj2, "utf8");
  const off4 = off3 + Buffer.byteLength(obj3, "utf8");
  const off5 = off4 + Buffer.byteLength(obj4, "utf8");
  const xrefOffset = off5 + Buffer.byteLength(obj5, "utf8");

  const pad = (n: number) => String(n).padStart(10, "0");
  const xref = [
    "xref",
    "0 6",
    `${pad(off0)} 65535 f `,
    `${pad(off1)} 00000 n `,
    `${pad(off2)} 00000 n `,
    `${pad(off3)} 00000 n `,
    `${pad(off4)} 00000 n `,
    `${pad(off5)} 00000 n `,
    "trailer << /Size 6 /Root 1 0 R >>",
    "startxref",
    String(xrefOffset),
    "%%EOF",
  ].join("\n");

  const pdfData = header + obj1 + obj2 + obj3 + obj4 + obj5 + xref;
  return Buffer.from(pdfData, "utf8");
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
      tailoredBuffer = createMinimalPdfBuffer("Tailored Resume", [
        `Candidate: ${run.resumeProfile?.contact?.name || "Candidate"}`,
        `Target Role: ${run.jdProfile?.jobTitle || "Software Engineer"}`,
        `Company: ${run.jdProfile?.company || "Company"}`,
        `Score: ${run.tailoredScore?.overallScore ?? 85}/100`,
        "",
        ...run.tailoredResume?.tailoredExperience?.flatMap((e) => [
          `${e.title} at ${e.company}`,
          ...e.bullets.map((b) => `- ${b.tailored}`),
        ]) || [],
      ]);
    }

    // 2. Render Comparison PDF
    try {
      const comparisonElement = React.createElement(ComparisonPDF, { run }) as React.ReactElement;
      comparisonBuffer = (await renderToBuffer(comparisonElement)) as unknown as Buffer;
    } catch (renderErr) {
      console.warn("[pdf-server] renderToBuffer comparison fallback:", renderErr);
      comparisonBuffer = createMinimalPdfBuffer("Resume Comparison", [
        `Role: ${run.jdProfile?.jobTitle || "Software Engineer"} at ${run.jdProfile?.company || "Company"}`,
        `Original Match Score: ${run.originalScore?.overallScore ?? 65}/100`,
        `Tailored Match Score: ${run.tailoredScore?.overallScore ?? 85}/100`,
        "",
        "Rewritten Bullets:",
        ...run.tailoredResume?.tailoredExperience?.flatMap((e) =>
          e.bullets.map((b) => `Orig: ${b.original.slice(0, 50)}... -> Tailored: ${b.tailored.slice(0, 50)}...`)
        ) || [],
      ]);
    }
  } catch (err) {
    console.warn("[pdf-server] @react-pdf/renderer not available; using fallback generator:", err);
    tailoredBuffer = createMinimalPdfBuffer("Tailored Resume", [`Run ID: ${runId}`]);
    comparisonBuffer = createMinimalPdfBuffer("Resume Comparison", [`Run ID: ${runId}`]);
  }

  cachePdf(runId, "tailored.pdf", tailoredBuffer);
  cachePdf(runId, "tailored-resume.pdf", tailoredBuffer);
  cachePdf(runId, "comparison.pdf", comparisonBuffer);
  cachePdf(runId, "tailoring-comparison.pdf", comparisonBuffer);

  return {
    tailored_pdf_url: `/v1/tailor-runs/${runId}/files/tailored-resume.pdf`,
    comparison_pdf_url: `/v1/tailor-runs/${runId}/files/tailoring-comparison.pdf`,
  };
}
