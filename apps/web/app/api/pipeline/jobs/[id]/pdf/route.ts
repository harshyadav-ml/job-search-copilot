/**
 * apps/web/app/api/pipeline/jobs/[id]/pdf/route.ts
 *
 * Route: GET /api/pipeline/jobs/:id/pdf?type=tailored|comparison
 * Serves or generates the Tailored Resume PDF or Comparison PDF for a given job
 * using the shared @copilot/pdf engine so outputs and filenames match services/tailoring.
 */

import { NextRequest, NextResponse } from "next/server";
import { getDetailedJobAsync, getCandidateProfileAsync } from "@/lib/storage/pipeline-db";
import { TailoringClient } from "@/lib/clients/tailoring";
import {
  buildExportFilename,
  generateComparisonPdf,
  generateComparisonPdfFromRun,
  generateTailoredPdfFromRun,
  generateTailoredResumePdf,
} from "@/lib/pdf-generator";
import { extractResumeSnapshot } from "@/lib/matching";
import type {
  PdfResumeGap,
  PdfResumeProfile,
  PdfRewrittenBullet,
  PdfTailoringRun,
} from "@copilot/pdf";

const tailoringClient = new TailoringClient();

interface StoredBullet {
  bullet_id?: string;
  original?: string;
  tailored?: string;
  changeReason?: string;
  keywordsAddressed?: string[];
  confidence?: "high" | "medium" | "low";
  riskFlag?: string;
  confirmed?: boolean;
  reviewAction?: "accept" | "revert" | "edit";
}

interface StoredExp {
  company: string;
  title?: string;
  bullets?: StoredBullet[];
}

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const jobId = params.id;
  const url = new URL(req.url);
  const type = url.searchParams.get("type") === "comparison" ? "comparison" : "tailored";

  if (!jobId) {
    return NextResponse.json({ error: "Missing job ID" }, { status: 400 });
  }

  try {
    const detailed = await getDetailedJobAsync(jobId);
    if (!detailed) {
      return NextResponse.json({ error: `Job '${jobId}' not found` }, { status: 404 });
    }

    const job = detailed.job || { title: "Software Engineer", company: "Company" };
    const run = (detailed.run || {}) as PdfTailoringRun;
    const tailoredResume = run?.tailoredResume || run?.tailored_resume;
    const resumeProfile = run?.resumeProfile || run?.resume_profile;

    // Enrich contact/skills/education/headline from stored candidate profile
    let candidateName = resumeProfile?.contact?.name || "Candidate";
    let candidateEmail = resumeProfile?.contact?.email || "";
    let candidatePhone = resumeProfile?.contact?.phone || "";
    let candidateLocation = resumeProfile?.contact?.location || "";
    let candidateLinkedin = resumeProfile?.contact?.linkedin || "";
    let candidateGithub = resumeProfile?.contact?.github || "";
    let profileSkills: string[] = [];
    let profileResumeObj: PdfResumeProfile | null = null;

    try {
      const profId = detailed.profile_id || "prof_default";
      const profile =
        (await getCandidateProfileAsync(profId)) ||
        (await getCandidateProfileAsync("prof_default"));
      if (profile) {
        profileResumeObj = (profile.resume_profile as PdfResumeProfile | null) || null;
        const snapshot = extractResumeSnapshot(profile.resume_raw, profile.candidate);
        if (!candidateName || candidateName === "Candidate") candidateName = snapshot.name;
        if (!candidateEmail) candidateEmail = snapshot.email;
        if (!candidatePhone) candidatePhone = snapshot.phone;
        if (!candidateLocation) candidateLocation = snapshot.location;
        if (!candidateLinkedin) candidateLinkedin = snapshot.linkedin;
        if (!candidateGithub) candidateGithub = snapshot.github;
        profileSkills = snapshot.skills;
      }
    } catch {
      // Optional profile lookup failure falls back cleanly to run payload
    }

    const downloadName = buildExportFilename(candidateName, job.title, type);

    const decisionMap = new Map(
      (detailed.bullet_decisions || []).map((d) => [d.bullet_id, d])
    );

    const applyBulletDecision = (b: StoredBullet): PdfRewrittenBullet => {
      const dec = b.bullet_id ? decisionMap.get(b.bullet_id) : undefined;
      if (dec) {
        if (dec.action === "revert") {
          return {
            bullet_id: b.bullet_id,
            original: b.original || "",
            tailored: b.original || "",
            changeReason: b.changeReason || "",
            keywordsAddressed: b.keywordsAddressed || [],
            confidence: b.confidence || "medium",
            riskFlag: b.riskFlag || "",
            confirmed: false,
            reviewAction: "revert",
          };
        }
        if (dec.action === "edit" && dec.final_text?.trim()) {
          return {
            bullet_id: b.bullet_id,
            original: b.original || "",
            tailored: dec.final_text.trim(),
            final_text: dec.final_text.trim(),
            changeReason: b.changeReason || "",
            keywordsAddressed: b.keywordsAddressed || [],
            confidence: b.confidence || "medium",
            riskFlag: b.riskFlag || "",
            confirmed: true,
            reviewAction: "edit",
          };
        }
        if (dec.action === "accept") {
          return {
            bullet_id: b.bullet_id,
            original: b.original || "",
            tailored: b.tailored || b.original || "",
            changeReason: b.changeReason || "",
            keywordsAddressed: b.keywordsAddressed || [],
            confidence: b.confidence || "medium",
            riskFlag: b.riskFlag || "",
            confirmed: true,
            reviewAction: "accept",
          };
        }
      }

      return {
        bullet_id: b.bullet_id,
        original: b.original || "",
        tailored: b.tailored || b.original || "",
        changeReason: b.changeReason || "",
        keywordsAddressed: b.keywordsAddressed || [],
        confidence: b.confidence || "medium",
        riskFlag: b.riskFlag || "",
        confirmed: b.confirmed,
        reviewAction: b.reviewAction,
      };
    };

    let pdfBuffer: Buffer | null = null;

    if (tailoredResume || resumeProfile || profileResumeObj) {
      const mergedProfile = {
        ...(profileResumeObj || {}),
        ...(resumeProfile || {}),
        contact: {
          name: candidateName,
          email: candidateEmail,
          phone: candidatePhone,
          location: candidateLocation,
          linkedin: candidateLinkedin,
          github: candidateGithub,
        },
        education: Array.isArray(resumeProfile?.education) && resumeProfile.education.length > 0
          ? resumeProfile.education
          : Array.isArray(profileResumeObj?.education)
          ? profileResumeObj.education
          : [],
        projects: Array.isArray(resumeProfile?.projects) && resumeProfile.projects.length > 0
          ? resumeProfile.projects
          : Array.isArray(profileResumeObj?.projects)
          ? profileResumeObj.projects
          : [],
        experience: Array.isArray(resumeProfile?.experience) && resumeProfile.experience.length > 0
          ? resumeProfile.experience
          : Array.isArray(profileResumeObj?.experience)
          ? profileResumeObj.experience
          : [],
        skills: Array.isArray(resumeProfile?.skills) && resumeProfile.skills.length > 0
          ? resumeProfile.skills
          : profileSkills,
        skillCategories: Array.isArray(resumeProfile?.skillCategories) && resumeProfile.skillCategories.length > 0
          ? resumeProfile.skillCategories
          : Array.isArray(profileResumeObj?.skillCategories)
          ? profileResumeObj.skillCategories
          : [],
        certifications: Array.isArray(resumeProfile?.certifications)
          ? resumeProfile.certifications
          : Array.isArray(profileResumeObj?.certifications)
          ? profileResumeObj.certifications
          : [],
        achievements: Array.isArray(resumeProfile?.achievements)
          ? resumeProfile.achievements
          : Array.isArray(profileResumeObj?.achievements)
          ? profileResumeObj.achievements
          : [],
        positionsOfResponsibility: Array.isArray(resumeProfile?.positionsOfResponsibility)
          ? resumeProfile.positionsOfResponsibility
          : Array.isArray(profileResumeObj?.positionsOfResponsibility)
          ? profileResumeObj.positionsOfResponsibility
          : [],
      };

      const normalizedExp = Array.isArray(tailoredResume?.tailoredExperience)
        ? (tailoredResume.tailoredExperience as StoredExp[]).map((exp) => ({
            company: exp.company,
            title: exp.title || "",
            bullets: (exp.bullets || []).map(applyBulletDecision),
          }))
        : [];

      const originalScoreObj = run?.originalScore || run?.original_score;
      const tailoredScoreObj = run?.tailoredScore || run?.tailored_score;
      const jdProfileObj = run?.jdProfile || run?.jd_profile;

      const unifiedRun: PdfTailoringRun = {
        id: run?.id || detailed.run_id || jobId,
        createdAt: run?.createdAt || new Date().toISOString(),
        resumeProfile: mergedProfile,
        jdProfile: {
          jobTitle: jdProfileObj?.jobTitle || job.title,
          company: jdProfileObj?.company || job.company,
          requiredSkills: jdProfileObj?.requiredSkills || [],
          preferredSkills: jdProfileObj?.preferredSkills || [],
          tools: jdProfileObj?.tools || [],
          keywords: jdProfileObj?.keywords || [],
        },
        originalScore: {
          overallScore: originalScoreObj?.overallScore ?? detailed.match_score ?? 0,
          criticalMissingRequirements: originalScoreObj?.criticalMissingRequirements || [],
        },
        tailoredScore: {
          overallScore: tailoredScoreObj?.overallScore ?? originalScoreObj?.overallScore ?? detailed.match_score ?? 0,
          criticalMissingRequirements: tailoredScoreObj?.criticalMissingRequirements || [],
        },
        tailoredResume: {
          tailoredSummary: tailoredResume?.tailoredSummary || mergedProfile.summary || "",
          tailoredSkills: tailoredResume?.tailoredSkills || mergedProfile.skills || profileSkills,
          tailoredExperience: normalizedExp,
        },
        gaps: Array.isArray(run?.gaps) ? (run.gaps as PdfResumeGap[]) : [],
      };

      pdfBuffer =
        type === "comparison"
          ? await generateComparisonPdfFromRun(unifiedRun)
          : await generateTailoredPdfFromRun(unifiedRun);
    } else if (detailed.run_id) {
      try {
        const remoteFilename = type === "comparison" ? "comparison.pdf" : "tailored-resume.pdf";
        pdfBuffer = await tailoringClient.getPdf(detailed.run_id, remoteFilename);
      } catch {
        // Proceed to minimal comparison/tailored generation if service is offline
      }
    }

    if (!pdfBuffer) {
      pdfBuffer =
        type === "comparison"
          ? await generateComparisonPdf({
              candidateName,
              jobTitle: job.title,
              company: job.company,
              originalScore: detailed.match_score ?? 0,
              tailoredScore: detailed.match_score ?? 0,
            })
          : await generateTailoredResumePdf({
              candidateName,
              candidateEmail,
              candidatePhone,
              candidateLocation,
              candidateLinkedin,
              candidateGithub,
              jobTitle: job.title,
              company: job.company,
              matchScore: detailed.match_score ?? 0,
              skills: profileSkills,
            });
    }

    return new NextResponse(pdfBuffer as unknown as BodyInit, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${downloadName}"`,
        "Content-Length": pdfBuffer.length.toString(),
        "Cache-Control": "no-store",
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
