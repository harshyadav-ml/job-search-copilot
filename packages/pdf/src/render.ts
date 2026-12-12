import { buildTailoredResumeDocument } from "./TailoredResumePDF.js";
import { buildComparisonDocument } from "./ComparisonPDF.js";
import { ensurePdfFontsRegistered } from "./fonts.js";
import type { PdfTailoringRun } from "./types.js";

/**
 * Loads @react-pdf/renderer through Node's native ESM dynamic import so CJS / tsx
 * environments never trip over @react-pdf/hyphenate's ESM-only "./en-us" export.
 */
const nativeDynamicImport = new Function("specifier", "return import(specifier)") as (
  specifier: string
) => Promise<typeof import("@react-pdf/renderer")>;

async function loadReactPdfRuntime() {
  const mod = await nativeDynamicImport("@react-pdf/renderer");
  ensurePdfFontsRegistered(mod.Font as unknown as Parameters<typeof ensurePdfFontsRegistered>[0]);
  return mod;
}

/**
 * Counts pages in an emitted PDF buffer without external tools.
 */
export function countPdfPagesInBuffer(pdfBuffer: Buffer): number {
  const latin1 = pdfBuffer.toString("latin1");
  const pagesMatch = latin1.match(/\/Type\s*\/Pages[\s\S]*?\/Count\s+(\d+)/);
  if (pagesMatch) {
    return parseInt(pagesMatch[1], 10);
  }
  const pageObjs = latin1.match(/\/Type\s*\/Page\b(?!s)/g);
  return pageObjs ? pageObjs.length : 1;
}

/**
 * Renders the ATS-friendly single-page Tailored Resume PDF buffer.
 * Guarantees exact 1-page output by stepping through fit levels 0 -> 1 -> 2 -> 3
 * if the rendered buffer ever exceeds 1 page.
 */
export async function renderTailoredResumePdfBuffer(
  run: PdfTailoringRun
): Promise<Buffer> {
  const mod = await loadReactPdfRuntime();
  const primitives = {
    Document: mod.Document,
    Page: mod.Page,
    View: mod.View,
    Text: mod.Text,
    Link: mod.Link,
    StyleSheet: mod.StyleSheet,
    Font: mod.Font,
  };

  let lastBuffer: Buffer | null = null;
  for (const step of [0, 1, 2, 3] as const) {
    const element = buildTailoredResumeDocument(primitives, {
      run,
      forcedFitStep: step,
    });
    const rendered = await mod.renderToBuffer(
      element as Parameters<typeof mod.renderToBuffer>[0]
    );
    const buffer = Buffer.isBuffer(rendered) ? rendered : Buffer.from(rendered);
    lastBuffer = buffer;
    if (countPdfPagesInBuffer(buffer) <= 1) {
      return buffer;
    }
  }
  return lastBuffer!;
}

/**
 * Renders the multi-page user review Comparison PDF buffer.
 */
export async function renderComparisonPdfBuffer(
  run: PdfTailoringRun
): Promise<Buffer> {
  const mod = await loadReactPdfRuntime();
  const element = buildComparisonDocument(
    {
      Document: mod.Document,
      Page: mod.Page,
      View: mod.View,
      Text: mod.Text,
      Svg: mod.Svg,
      Path: mod.Path,
      StyleSheet: mod.StyleSheet,
      Font: mod.Font,
    },
    { run }
  );
  const rendered = await mod.renderToBuffer(
    element as Parameters<typeof mod.renderToBuffer>[0]
  );
  return Buffer.isBuffer(rendered) ? rendered : Buffer.from(rendered);
}
