/**
 * apps/web/app/api/pipeline/jobs/[id]/pdf/route.ts
 *
 * Route: GET /api/pipeline/jobs/:id/pdf?type=tailored|comparison
 * Serves or generates the Tailored Resume PDF or Comparison PDF for a given job.
 */

import { NextRequest, NextResponse } from "next/server";
import { getDetailedJobAsync, getCandidateProfileAsync } from "@/lib/storage/pipeline-db";
import { TailoringClient } from "@/lib/clients/tailoring";
import { generateTailoredResumePdf, generateComparisonPdf } from "@/lib/pdf-generator";
import { extractResumeSnapshot } from "@/lib/matching";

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
    const filename = type === "comparison" ? "comparison.pdf" : "tailored-resume.pdf";
    const safeCompanySlug = (detailed.job?.company || "role")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const downloadName =
      type === "comparison"
        ? `comparison-${safeCompanySlug}-${jobId}.pdf`
        : `tailored-resume-${safeCompanySlug}-${jobId}.pdf`;

    let pdfBuffer: Buffer | null = null;

    // 1. Try to fetch from Tailoring Service if runId exists
    if (runId) {
      try {
        pdfBuffer = await tailoringClient.getPdf(runId, filename);
      } catch {
        // Tailoring service offline or file not in server cache — proceed to dynamic fallback
      }
    }

    // 2. Dynamic generation fallback from stored SQLite / pipeline data
    if (!pdfBuffer) {
      interface PdfBullet { bullet_id?: string; original?: string; tailored?: string; changeReason?: string }
      interface PdfExp { company: string; title?: string; bullets?: PdfBullet[] }
      interface PdfProject {
        name: string;
        description?: string;
        dates?: string;
        url?: string;
        technologies?: string[];
        bullets?: string[];
      }
      interface PdfGap { name?: string; importance?: string; suggestedAction?: string }
      interface PdfEducation {
        school?: string;
        institution?: string;
        degree?: string;
        field?: string;
        graduationDate?: string;
        dates?: string;
        year?: string;
        gpa?: string;
      }
      interface PdfRunShape {
        tailoredResume?: { tailoredExperience?: PdfExp[]; tailoredSummary?: string; tailoredSkills?: string[] };
        tailored_resume?: { tailoredExperience?: PdfExp[]; tailoredSummary?: string; tailoredSkills?: string[] };
        originalScore?: { overallScore?: number };
        original_score?: { overallScore?: number };
        tailoredScore?: { overallScore?: number };
        tailored_score?: { overallScore?: number };
        gaps?: PdfGap[];
        resumeProfile?: {
          projects?: PdfProject[];
          education?: PdfEducation[];
          contact?: { name?: string; email?: string; phone?: string; location?: string; linkedin?: string; github?: string };
        };
        resume_profile?: {
          projects?: PdfProject[];
          education?: PdfEducation[];
          contact?: { name?: string; email?: string; phone?: string; location?: string; linkedin?: string; github?: string };
        };
      }
      const run = (detailed.run || {}) as PdfRunShape;
      const job = detailed.job || { title: "Software Engineer", company: "Company" };
      const tailoredResume = run?.tailoredResume || run?.tailored_resume;
      const originalScoreObj = run?.originalScore || run?.original_score;
      const tailoredScoreObj = run?.tailoredScore || run?.tailored_score;

      if (type === "comparison") {
        const comparisons: Array<{ original: string; tailored: string; reason?: string }> = [];
        if (tailoredResume?.tailoredExperience) {
          for (const exp of tailoredResume.tailoredExperience) {
            for (const b of exp.bullets || []) {
              comparisons.push({
                original: b.original || b.bullet_id || "",
                tailored: b.tailored || "",
                reason: b.changeReason || "",
              });
            }
          }
        }

        const gaps = Array.isArray(run?.gaps)
          ? run.gaps.map((g) => ({
              name: g.name || "Domain specific",
              importance: g.importance || "Medium",
              suggestedAction: g.suggestedAction || "",
            }))
          : [];

        pdfBuffer = generateComparisonPdf({
          jobTitle: job.title,
          company: job.company,
          originalScore: originalScoreObj?.overallScore ?? detailed.match_score ?? 65,
          tailoredScore: tailoredScoreObj?.overallScore ?? 92,
          comparisons,
          gaps,
        });
      } else {
        // Tailored resume
        const resumeProfile = run?.resumeProfile || run?.resume_profile;
        const origProjects = Array.isArray(resumeProfile?.projects) ? resumeProfile.projects : [];
        const origProjectNames = new Set(origProjects.map((p) => String(p.name || "").toLowerCase()));

        const experience: Array<{ company: string; title: string; bullets: string[] }> = [];
        const projects: Array<{ name: string; description?: string; bullets: string[] }> = [];

        if (tailoredResume?.tailoredExperience) {
          for (const exp of tailoredResume.tailoredExperience) {
            const isProj =
              String(exp.title || "").toLowerCase() === "project" ||
              origProjectNames.has(String(exp.company || "").toLowerCase());
            const bullets = (exp.bullets || []).map((b) => b.tailored || b.original || "");
            if (isProj) {
              const origProj = origProjects.find(
                (p) => String(p.name || "").toLowerCase() === String(exp.company || "").toLowerCase()
              );
              projects.push({
                name: exp.company,
                description: origProj?.description,
                bullets,
              });
            } else {
              experience.push({
                company: exp.company,
                title: exp.title || "",
                bullets,
              });
            }
          }
        }

        // Retrieve full candidate contact, education, projects from candidate_profiles / resume_profile
        let candidateName = resumeProfile?.contact?.name || "Candidate";
        let candidateEmail = resumeProfile?.contact?.email || "";
        let candidatePhone = resumeProfile?.contact?.phone || "";
        let candidateLocation = resumeProfile?.contact?.location || "";
        let candidateLinkedin = resumeProfile?.contact?.linkedin || "";
        let candidateGithub = resumeProfile?.contact?.github || "";
        let profileSkills: string[] = [];
        try {
          const profId = detailed.profile_id || "prof_default";
          const profile = (await getCandidateProfileAsync(profId)) || (await getCandidateProfileAsync("prof_default"));
          if (profile) {
            const snapshot = extractResumeSnapshot(profile.resume_raw, profile.candidate);
            if (!candidateName || candidateName === "Candidate") candidateName = snapshot.name;
            if (!candidateEmail) candidateEmail = snapshot.email;
            if (!candidatePhone) candidatePhone = snapshot.phone;
            if (!candidateLocation) candidateLocation = snapshot.location;
            if (!candidateLinkedin) candidateLinkedin = snapshot.linkedin;
            if (!candidateGithub) candidateGithub = snapshot.github;
            profileSkills = snapshot.skills;
          }
        } catch {}

        const normalizedOrigProjects = origProjects.map((p) => ({
          ...p,
          bullets: Array.isArray(p.bullets) ? p.bullets : [],
        }));
        const normalizedEducation = (
          Array.isArray(resumeProfile?.education) ? resumeProfile.education : []
        ).map((e) => ({
          institution: e.institution || e.school || "",
          degree: e.degree || "",
          field: e.field,
          graduationDate: e.graduationDate || e.dates || e.year,
          gpa: e.gpa,
        }));

        pdfBuffer = generateTailoredResumePdf({
          candidateName,
          candidateEmail,
          candidatePhone,
          candidateLocation,
          candidateLinkedin,
          candidateGithub,
          jobTitle: job.title,
          company: job.company,
          matchScore: tailoredScoreObj?.overallScore ?? detailed.match_score ?? undefined,
          summary:
            tailoredResume?.tailoredSummary ||
            `Technical candidate aligned for ${job.title} at ${job.company}.`,
          skills: tailoredResume?.tailoredSkills || profileSkills,
          experience,
          projects: projects.length > 0 ? projects : normalizedOrigProjects,
          education: normalizedEducation,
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
