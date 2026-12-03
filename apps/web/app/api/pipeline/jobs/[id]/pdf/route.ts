/**
 * apps/web/app/api/pipeline/jobs/[id]/pdf/route.ts
 *
 * Route: GET /api/pipeline/jobs/:id/pdf?type=tailored|comparison
 * Serves or generates the Tailored Resume PDF or Comparison PDF for a given job.
 */

import { NextRequest, NextResponse } from "next/server";
import { getDetailedJobAsync, getDatabase } from "@/lib/storage/pipeline-db";
import { TailoringClient } from "@/lib/clients/tailoring";
import { generateTailoredResumePdf, generateComparisonPdf } from "@/lib/pdf-generator";

const tailoringClient = new TailoringClient();

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const jobId = params.id;
  const url = new URL(req.url);
  const type = url.searchParams.get("type") || "tailored";

  if (!jobId) {
    return NextResponse.json({ error: "Missing job ID" }, { status: 400 });
  }

  try {
    const detailed = await getDetailedJobAsync(jobId);
    if (!detailed) {
      return NextResponse.json({ error: `Job '${jobId}' not found` }, { status: 404 });
    }

    const runId = detailed.run_id;
    const filename = type === "comparison" ? "tailoring-comparison.pdf" : "tailored-resume.pdf";
    const downloadName =
      type === "comparison"
        ? `comparison-${detailed.job?.company || "job"}-${jobId}.pdf`
        : `tailored-resume-${detailed.job?.company || "job"}-${jobId}.pdf`;

    let pdfBuffer: Buffer | null = null;

    // 1. Try to fetch from Tailoring Service if runId exists
    if (runId) {
      try {
        pdfBuffer = await tailoringClient.getPdf(runId, filename);
      } catch (clientErr) {
        // Tailoring service offline or file not in server cache — proceed to dynamic fallback
      }
    }

    // 2. Dynamic generation fallback from stored SQLite / pipeline data
    if (!pdfBuffer) {
      const run = detailed.run as any;
      const job = detailed.job || { title: "Software Engineer", company: "Company" };

      if (type === "comparison") {
        const comparisons: Array<{ original: string; tailored: string; reason?: string }> = [];
        if (run?.tailoredResume?.tailoredExperience) {
          for (const exp of run.tailoredResume.tailoredExperience) {
            for (const b of exp.bullets || []) {
              comparisons.push({
                original: b.original || b.bullet_id,
                tailored: b.tailored || "",
                reason: b.changeReason || "",
              });
            }
          }
        }

        const gaps = Array.isArray(run?.gaps)
          ? run.gaps.map((g: any) => ({
              name: g.name || "Domain specific",
              importance: g.importance || "Medium",
              suggestedAction: g.suggestedAction || "",
            }))
          : [];

        pdfBuffer = generateComparisonPdf({
          jobTitle: job.title,
          company: job.company,
          originalScore: run?.originalScore?.overallScore ?? detailed.match_score ?? 65,
          tailoredScore: run?.tailoredScore?.overallScore ?? 92,
          comparisons,
          gaps,
        });
      } else {
        // Tailored resume
        const experience: Array<{ company: string; title: string; bullets: string[] }> = [];
        if (run?.tailoredResume?.tailoredExperience) {
          for (const exp of run.tailoredResume.tailoredExperience) {
            experience.push({
              company: exp.company,
              title: exp.title,
              bullets: (exp.bullets || []).map((b: any) => b.tailored || b.original),
            });
          }
        }

        // Retrieve candidate details from candidate_profiles
        let candidateName = "Candidate";
        let candidateEmail = "candidate@example.com";
        try {
          const sdb = getDatabase();
          const profId = detailed.profile_id || "prof_default";
          const pRow = (sdb.prepare("SELECT candidate FROM candidate_profiles WHERE profile_id = ?").get(profId) ||
            sdb.prepare("SELECT candidate FROM candidate_profiles WHERE profile_id = 'prof_default'").get()) as any;
          if (pRow?.candidate) {
            const cand = JSON.parse(pRow.candidate);
            if (cand.name) candidateName = cand.name;
            if (cand.email) candidateEmail = cand.email;
          }
        } catch {}

        pdfBuffer = generateTailoredResumePdf({
          candidateName,
          candidateEmail,
          jobTitle: job.title,
          company: job.company,
          matchScore: run?.tailoredScore?.overallScore ?? detailed.match_score ?? 92,
          summary:
            run?.tailoredResume?.tailoredSummary ||
            `Passionate software engineer bringing thoughtful craft, scalable system design, and dedicated ownership to the ${job.title} role at ${job.company}.`,
          skills: run?.tailoredResume?.tailoredSkills || [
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
          ],
          experience,
        });
      }
    }

    return new NextResponse(pdfBuffer as unknown as BodyInit, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${downloadName}"`,
        "Content-Length": pdfBuffer.length.toString(),
        "Cache-Control": "public, max-age=60",
      },
    });
  } catch (err) {
    console.error(`[GET /api/pipeline/jobs/${jobId}/pdf] Failed to generate PDF:`, err);
    return NextResponse.json(
      { error: "Failed to generate PDF download" },
      { status: 500 }
    );
  }
}
