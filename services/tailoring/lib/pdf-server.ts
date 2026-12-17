/**
 * services/tailoring/lib/pdf-server.ts
 *
 * Server-side PDF generation for Tailored Resume and Comparison.
 * Delegates rendering directly to @copilot/pdf so server exports match
 * client exports (A4, Source Sans 3 embedded fonts, ATS layout, metadata).
 */

import fs from "fs";
import path from "path";
import {
  buildExportFilename,
  renderComparisonPdfBuffer,
  renderTailoredResumePdfBuffer,
  type PdfTailoringRun,
} from "@copilot/pdf";
import type { TailoringRun } from "@/types";

export { buildExportFilename };

// In-memory cache for fast file serving + download filename parity
const _PDF_BUFFER_CACHE = new Map<
  string,
  { buffer: Buffer; contentType: string; downloadFilename?: string }
>();

export const RUN_ID_REGEX = /^run_[a-zA-Z0-9_-]+$/;
export const ALLOWED_EXPORT_FILENAMES = new Set([
  "tailored-resume.pdf",
  "comparison.pdf",
  "tailoring-comparison.pdf",
]);

const _unwritableExportDirs = new Set<string>();

function ensureWritableExportDir(dirPath: string): boolean {
  if (_unwritableExportDirs.has(dirPath)) return false;
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
    fs.accessSync(dirPath, fs.constants.W_OK);
    return true;
  } catch {
    _unwritableExportDirs.add(dirPath);
    return false;
  }
}

export function resolveExportBaseDir(): string {
  const configured = process.env.FILE_STORAGE_PATH?.trim();
  const fallback = path.resolve(path.join(process.cwd(), "var", "exports"));
  if (!configured) {
    return fallback;
  }
  const resolvedConfigured = path.resolve(configured);
  if (ensureWritableExportDir(resolvedConfigured)) {
    return resolvedConfigured;
  }
  ensureWritableExportDir(fallback);
  return fallback;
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

export function getCachedPdf(
  runId: string,
  filename: string
): { buffer: Buffer; contentType: string; downloadFilename?: string } | null {
  const safePath = resolveSafeExportPath(runId, filename);
  if (!safePath) {
    return null;
  }

  const key = `${runId}:${filename}`;
  if (_PDF_BUFFER_CACHE.has(key)) {
    return _PDF_BUFFER_CACHE.get(key)!;
  }

  if (fs.existsSync(safePath.filePath)) {
    const buffer = fs.readFileSync(safePath.filePath);
    return { buffer, contentType: "application/pdf" };
  }

  return null;
}

export function cachePdf(
  runId: string,
  filename: string,
  buffer: Buffer,
  downloadFilename?: string
): void {
  const safePath = resolveSafeExportPath(runId, filename);
  if (!safePath) {
    return;
  }

  const key = `${runId}:${filename}`;
  _PDF_BUFFER_CACHE.set(key, { buffer, contentType: "application/pdf", downloadFilename });

  try {
    if (!fs.existsSync(safePath.runDir)) {
      fs.mkdirSync(safePath.runDir, { recursive: true });
    }
    fs.writeFileSync(safePath.filePath, buffer);
  } catch (err) {
    console.warn(`[pdf-server] Warning: could not write PDF to disk for run ${runId}:`, err);
  }
}

export function clearCachedPdf(runId: string): void {
  for (const fname of Array.from(ALLOWED_EXPORT_FILENAMES)) {
    _PDF_BUFFER_CACHE.delete(`${runId}:${fname}`);
    const safePath = resolveSafeExportPath(runId, fname);
    if (safePath && fs.existsSync(safePath.filePath)) {
      try {
        fs.unlinkSync(safePath.filePath);
      } catch {}
    }
  }
}

export async function generateServerPdfs(
  runId: string,
  run: TailoringRun
): Promise<{ tailored_pdf_url: string; comparison_pdf_url: string }> {
  const pdfRun = run as unknown as PdfTailoringRun;
  const [tailoredBuffer, comparisonBuffer] = await Promise.all([
    renderTailoredResumePdfBuffer(pdfRun),
    renderComparisonPdfBuffer(pdfRun),
  ]);

  const candidateName = pdfRun?.resumeProfile?.contact?.name || pdfRun?.resume_profile?.contact?.name;
  const targetRole =
    pdfRun?.jdProfile?.jobTitle ||
    pdfRun?.jd_profile?.jobTitle ||
    pdfRun?.resumeProfile?.headline ||
    pdfRun?.resume_profile?.headline;
  const tailoredName = buildExportFilename(candidateName, targetRole, "tailored");
  const comparisonName = buildExportFilename(candidateName, targetRole, "comparison");

  cachePdf(runId, "tailored-resume.pdf", tailoredBuffer, tailoredName);
  cachePdf(runId, "comparison.pdf", comparisonBuffer, comparisonName);
  cachePdf(runId, "tailoring-comparison.pdf", comparisonBuffer, comparisonName);

  return {
    tailored_pdf_url: `/v1/tailor-runs/${runId}/files/tailored-resume.pdf`,
    comparison_pdf_url: `/v1/tailor-runs/${runId}/files/comparison.pdf`,
  };
}
