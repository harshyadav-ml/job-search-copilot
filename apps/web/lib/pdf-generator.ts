/**
 * apps/web/lib/pdf-generator.ts
 *
 * Standalone, robust PDF generator that creates valid PDF-1.4 documents
 * for Tailored Resume and Resume Comparison.
 * Requires zero native bindings or external binary dependencies.
 */

export interface TailoredResumeData {
  candidateName?: string;
  candidateEmail?: string;
  jobTitle?: string;
  company?: string;
  matchScore?: number;
  summary?: string;
  skills?: string[];
  experience?: Array<{
    company: string;
    title: string;
    bullets: string[];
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

/**
 * Low-level PDF-1.4 document builder.
 */
function buildSimplePdf(title: string, sections: Array<{ heading?: string; items: string[] }>): Buffer {
  const lines: string[] = [];

  for (const sec of sections) {
    if (sec.heading) {
      lines.push("");
      lines.push(`--- ${sec.heading.toUpperCase()} ---`);
    }
    for (const item of sec.items) {
      // Split long lines to fit page width (max ~80 chars per line)
      if (item.length > 80) {
        const words = item.split(" ");
        let current = "";
        for (const w of words) {
          if ((current + " " + w).trim().length > 80) {
            lines.push(current.trim());
            current = "  " + w;
          } else {
            current = (current + " " + w).trim();
          }
        }
        if (current.trim()) lines.push(current.trim());
      } else {
        lines.push(item);
      }
    }
  }

  const safeLines = lines.map((l) => l.replace(/[()\\]/g, ""));
  const maxLinesPerPage = 42;
  const pageLines = safeLines.slice(0, maxLinesPerPage);

  const streamContent = [
    "BT",
    "/F1 16 Tf",
    "50 740 Td",
    `(${title.replace(/[()\\]/g, "")}) Tj`,
    "/F1 9 Tf",
    "0 -24 Td",
    ...pageLines.map((l, idx) => {
      if (!l) return "0 -12 Td () Tj";
      const isHeading = l.startsWith("---");
      const font = isHeading ? "/F2 10 Tf\n" : "/F1 9 Tf\n";
      return `${font}0 -14 Td (${l.slice(0, 85)}) Tj`;
    }),
    "ET",
  ].join("\n");

  const header = "%PDF-1.4\n";
  const obj1 = "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n";
  const obj2 = "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n";
  const obj3 = "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >> endobj\n";
  const obj4 = "4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n";
  const obj5 = "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj\n";
  const obj6 = `6 0 obj << /Length ${Buffer.byteLength(streamContent, "utf-8")} >>\nstream\n${streamContent}\nendstream\nendobj\n`;

  const offset1 = Buffer.byteLength(header, "utf-8");
  const offset2 = offset1 + Buffer.byteLength(obj1, "utf-8");
  const offset3 = offset2 + Buffer.byteLength(obj2, "utf-8");
  const offset4 = offset3 + Buffer.byteLength(obj3, "utf-8");
  const offset5 = offset4 + Buffer.byteLength(obj4, "utf-8");
  const offset6 = offset5 + Buffer.byteLength(obj5, "utf-8");
  const xrefOffset = offset6 + Buffer.byteLength(obj6, "utf-8");

  const pad = (n: number) => String(n).padStart(10, "0");
  const xref = [
    "xref",
    "0 7",
    "0000000000 65535 f ",
    `${pad(offset1)} 00000 n `,
    `${pad(offset2)} 00000 n `,
    `${pad(offset3)} 00000 n `,
    `${pad(offset4)} 00000 n `,
    `${pad(offset5)} 00000 n `,
    `${pad(offset6)} 00000 n `,
    `trailer << /Size 7 /Root 1 0 R >>`,
    `startxref`,
    `${xrefOffset}`,
    `%%EOF`,
  ].join("\n");

  const fullPdf = header + obj1 + obj2 + obj3 + obj4 + obj5 + obj6 + xref;
  return Buffer.from(fullPdf, "utf-8");
}

/**
 * Builds a Tailored Resume PDF buffer.
 */
export function generateTailoredResumePdf(data: TailoredResumeData): Buffer {
  const sections: Array<{ heading?: string; items: string[] }> = [
    {
      heading: "Overview",
      items: [
        `Candidate: ${data.candidateName || "Candidate"} (${data.candidateEmail || "alex.mercer@example.com"})`,
        `Target Role: ${data.jobTitle || "Software Engineer"} at ${data.company || "Target Company"}`,
        `Tailored Match Score: ${data.matchScore ?? 92}%`,
      ],
    },
  ];

  if (data.summary) {
    sections.push({
      heading: "Executive Summary",
      items: [data.summary],
    });
  }

  if (data.skills && data.skills.length > 0) {
    sections.push({
      heading: "Core Technical Stack",
      items: [data.skills.join(" • ")],
    });
  }

  if (data.experience && data.experience.length > 0) {
    const expItems: string[] = [];
    for (const exp of data.experience) {
      expItems.push(`${exp.title} — ${exp.company}`);
      for (const b of exp.bullets) {
        expItems.push(`• ${b}`);
      }
      expItems.push("");
    }
    sections.push({
      heading: "Tailored Experience",
      items: expItems,
    });
  }

  return buildSimplePdf(`Tailored Resume: ${data.jobTitle || "Role"}`, sections);
}

/**
 * Builds a Resume Comparison PDF buffer.
 */
export function generateComparisonPdf(data: ComparisonResumeData): Buffer {
  const sections: Array<{ heading?: string; items: string[] }> = [
    {
      heading: "Executive Match Assessment",
      items: [
        `Target Opportunity: ${data.jobTitle || "Software Engineer"} at ${data.company || "Company"}`,
        `Original Match Score: ${data.originalScore ?? 62}%`,
        `Tailored Match Score: ${data.tailoredScore ?? 92}% (Delta: +${(data.tailoredScore ?? 92) - (data.originalScore ?? 62)}%)`,
      ],
    },
  ];

  if (data.comparisons && data.comparisons.length > 0) {
    const compItems: string[] = [];
    for (const c of data.comparisons) {
      compItems.push(`[Original]  ${c.original}`);
      compItems.push(`[Tailored]  ${c.tailored}`);
      if (c.reason) {
        compItems.push(`[Focus]     ${c.reason}`);
      }
      compItems.push("");
    }
    sections.push({
      heading: "Experience Rewrites Comparison",
      items: compItems,
    });
  }

  if (data.gaps && data.gaps.length > 0) {
    const gapItems: string[] = [];
    for (const g of data.gaps) {
      gapItems.push(`• ${g.name} (${g.importance || "Medium"} Importance)`);
      if (g.suggestedAction) {
        gapItems.push(`  Recommendation: ${g.suggestedAction}`);
      }
    }
    sections.push({
      heading: "Identified Gaps & Bridge Strategy",
      items: gapItems,
    });
  }

  return buildSimplePdf(`Resume Comparison: ${data.jobTitle || "Role"}`, sections);
}
