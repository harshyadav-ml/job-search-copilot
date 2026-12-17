/**
 * services/tailoring/test/phase3.test.ts
 *
 * Comprehensive Test Suite for Phase 3: Tailoring Service Adaptations.
 * Tests Steps 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, and 3.7.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { z, ZodError } from "zod";
import {
  CandidateProfileSchema,
  MatchResultSchema,
  MatchItemSchema,
  ResumeProfileSchema as ResumeProfileSchemaFromContracts,
  TailorRunAcceptedSchema,
  TailoringRunSchema,
  DecisionsRequestSchema,
  DecisionsResponseSchema,
  EvidenceLedgerSchema,
} from "@copilot/contracts";
import {
  createCandidateProfile,
  getCandidateProfile,
  matchJobs,
  createTailorRun,
  getTailorRun,
  processDecisions,
  ReviewGateError,
} from "../lib/orchestrator.js";
import { checkBulletHeuristics } from "../lib/heuristics.js";
import { buildEvidenceLedger } from "../lib/evidence.js";
import { getCachedPdf, generateServerPdfs } from "../lib/pdf-server.js";

// Test Fixtures
const SAMPLE_RESUME = `
Alex Mercer
alex.mercer@example.com | 555-0199 | San Francisco, CA
LinkedIn: linkedin.com/in/alexmercer | GitHub: github.com/alexmercer

SUMMARY
Senior Software Engineer with 7 years of experience building scalable distributed systems, REST APIs, and microservices using Python, TypeScript, React, and PostgreSQL.

SKILLS
Python, TypeScript, JavaScript, React, Node.js, PostgreSQL, Docker, Redis, AWS, Git

EXPERIENCE
Senior Backend Engineer | CloudScale Inc.
2021-03 - Present
- Designed and maintained distributed event streaming services processing 10M messages daily using Python and Redis.
- Optimized database query performance and indexes in PostgreSQL, reducing P99 latency by 40ms.
- Built microservices and GraphQL/REST APIs deployed on AWS ECS with Docker containers.

Software Engineer | DevWorks LLC
2018-06 - 2021-02
- Developed responsive web applications using React and TypeScript.
- Implemented user authentication and role-based access control workflows with Node.js and PostgreSQL.
- Collaborated in an agile team of 8 engineers following CI/CD practices.

EDUCATION
B.S. in Computer Science | University of California, Berkeley
2014 - 2018
`;

const SAMPLE_JOB = {
  job_id: "job_0123456789abcdef",
  title: "Senior Backend Engineer",
  company: "Apex Platforms",
  description: `
We are looking for a Senior Backend Engineer to join our core systems team.
Requirements:
- 5+ years of software engineering experience.
- Strong proficiency in Python or TypeScript.
- Hands-on experience with PostgreSQL and distributed caching (Redis).
- Experience with Docker, microservices, and cloud infrastructure (AWS).
- Experience with Rust and Kubernetes is a big plus.
Responsibilities:
- Build low-latency backend services and reliable APIs.
- Collaborate with product and infrastructure teams.
  `.trim(),
};

// ── Step 3.1: Persistent Candidate Profile ───────────────────────────────────

test("Step 3.1: Persistent Candidate Profile creation and retrieval", async () => {
  const profile = await createCandidateProfile({
    candidate: {
      name: "Alex Mercer",
      email: "alex.mercer@example.com",
      linkedin_url: "https://linkedin.com/in/alexmercer",
    },
    resume_raw: SAMPLE_RESUME,
    resume_format: "text",
    target_roles: ["Senior Backend Engineer", "Staff Engineer"],
    target_locations: ["San Francisco, CA", "Remote"],
  });

  assert.ok(profile.profile_id);
  assert.match(profile.profile_id, /^prof_[a-zA-Z0-9_-]+$/);
  assert.equal(profile.candidate.name, "Alex Mercer");
  assert.equal(profile.candidate.email, "alex.mercer@example.com");

  // Verify Zod schema compliance
  assert.doesNotThrow(() => {
    CandidateProfileSchema.parse(profile);
  });

  // Verify resume profile sections extracted
  assert.ok(profile.resume_profile);
  assert.ok(profile.resume_profile.skills.length > 0);
  assert.ok(profile.resume_profile.skills.some((s) => s.toLowerCase().includes("python")));
  assert.ok(profile.resume_profile.experience.length >= 2);

  // Test retrieval
  const retrieved = await getCandidateProfile(profile.profile_id);
  assert.ok(retrieved);
  assert.equal(retrieved.profile_id, profile.profile_id);
  assert.equal(retrieved.candidate.name, "Alex Mercer");
});

test("Step 3.1: getCandidateProfile returns null for non-existent profile", async () => {
  const nonExistent = await getCandidateProfile("prof_nonexistent_999");
  assert.equal(nonExistent, null);
});

// ── Step 3.2: Shortlist Pre-scorer (/v1/match) ────────────────────────────────

test("Step 3.2: Shortlist pre-scorer matches jobs, clamps score range, and caches", async () => {
  // First ensure profile exists
  const profile = await createCandidateProfile({
    candidate: {
      name: "Alex Mercer",
      email: "alex.mercer@example.com",
    },
    resume_raw: SAMPLE_RESUME,
  });

  const matchRequest = {
    schema_version: "1.0",
    profile_id: profile.profile_id,
    jobs: [
      {
        job_id: "job_0123456789abcdef",
        title: "Senior Backend Engineer",
        company: "Apex Platforms",
        description: SAMPLE_JOB.description,
      },
      {
        job_id: "job_0123456789fedcba",
        title: "Full Stack Engineer",
        company: "BrightLab",
        description: "Looking for a full stack developer skilled in React, Node.js, and TypeScript.",
      },
    ],
  };

  const matchResult = await matchJobs(matchRequest);

  // Validate contract schema
  assert.doesNotThrow(() => {
    MatchResultSchema.parse(matchResult);
  });

  assert.equal(matchResult.results.length, 2);
  assert.equal(matchResult.failed.length, 0);

  const firstResult = matchResult.results.find((r) => r.job_id === "job_0123456789abcdef")!;
  assert.ok(firstResult);
  assert.ok(firstResult.match_score >= 0 && firstResult.match_score <= 100);

  // Clamped score_range = [score - 10, score + 10]
  const [minScore, maxScore] = firstResult.score_range;
  assert.equal(minScore, Math.max(0, firstResult.match_score - 10));
  assert.equal(maxScore, Math.min(100, firstResult.match_score + 10));
  assert.ok(firstResult.explanation.length > 0);

  // Verify caching: second call returns same results without failing
  const cachedMatchResult = await matchJobs(matchRequest);
  assert.equal(cachedMatchResult.results.length, 2);
  assert.equal(cachedMatchResult.results[0].match_score, firstResult.match_score);
});

test("Step 3.2: Shortlist pre-scorer isolates per-job errors in failed[]", async () => {
  const profile = await createCandidateProfile({
    candidate: {
      name: "Alex Mercer",
      email: "alex.mercer@example.com",
    },
    resume_raw: SAMPLE_RESUME,
  });

  const matchRequest = {
    schema_version: "1.0",
    profile_id: profile.profile_id,
    jobs: [
      {
        job_id: "job_0123456789abcdef",
        title: "Senior Backend Engineer",
        company: "Apex Platforms",
        description: SAMPLE_JOB.description,
      },
      {
        job_id: "job_broken_invalid_11",
        title: "Broken Job",
        company: "Broken Inc",
        description: "", // empty description causes per-job failure
      },
    ],
  };

  const matchResult = await matchJobs(matchRequest);
  assert.ok(matchResult.results.some((r) => r.job_id === "job_0123456789abcdef"));
  assert.ok(matchResult.failed.some((f) => f.job_id === "job_broken_invalid_11"));
});

async function waitForRunCompletion(runId: string) {
  let run = await getTailorRun(runId);
  let retries = 40;
  while (run && (!run.tailoredResume || run.status === "queued" || run.status === "running") && retries > 0) {
    await new Promise((r) => setTimeout(r, 50));
    run = await getTailorRun(runId);
    retries--;
  }
  return run!;
}

// ── Step 3.3: Accept job_id and generate stable bullet_id ────────────────────

test("Step 3.3: createTailorRun returns 202 Accepted and generates stable bullet_id", async () => {
  const profile = await createCandidateProfile({
    candidate: {
      name: "Alex Mercer",
      email: "alex.mercer@example.com",
    },
    resume_raw: SAMPLE_RESUME,
  });

  const accepted = await createTailorRun({
    schema_version: "1.0",
    idempotency_key: "idem_test_key_001",
    profile_id: profile.profile_id,
    job: SAMPLE_JOB,
  });

  // Verify 202 response schema
  assert.doesNotThrow(() => {
    TailorRunAcceptedSchema.parse(accepted);
  });
  assert.match(accepted.run_id, /^run_[a-zA-Z0-9_-]+$/);
  assert.match(accepted.task_id, /^task_[a-zA-Z0-9_-]+$/);

  // Test idempotency: same key returns same run_id
  const acceptedAgain = await createTailorRun({
    schema_version: "1.0",
    idempotency_key: "idem_test_key_001",
    profile_id: profile.profile_id,
    job: SAMPLE_JOB,
  });
  assert.equal(acceptedAgain.run_id, accepted.run_id);

  // Wait for run completion
  const run = await waitForRunCompletion(accepted.run_id);

  assert.ok(run);
  assert.equal(run.job_id, SAMPLE_JOB.job_id);
  assert.equal(run.profile_id, profile.profile_id);
  assert.ok(["success", "partial"].includes(run.status));

  // Verify steps progress
  assert.equal(run.steps?.parse_resume, "cached");
  assert.equal(run.steps?.parse_jd, "ok");

  // Verify stable bullet_id formatting (b_0001, b_0002, ...)
  assert.ok(run.tailoredResume);
  const allBullets = run.tailoredResume.tailoredExperience.flatMap((e) => e.bullets);
  assert.ok(allBullets.length > 0);
  for (let i = 0; i < allBullets.length; i++) {
    const b = allBullets[i];
    assert.match(b.bullet_id, /^b_[0-9]{4,}$/);
    const expectedId = `b_${String(i + 1).padStart(4, "0")}`;
    assert.equal(b.bullet_id, expectedId);
  }

  // Verify TailoringRun schema
  assert.doesNotThrow(() => {
    TailoringRunSchema.parse(run);
  });
});

// ── Step 3.4 & 3.5: Heuristics, Review Gate & Evidence Ledger ─────────────────

test("Step 3.4: Heuristics detects fabricated metrics (percentages)", () => {
  const orig = "Engineered distributed microservices using Python and Redis.";
  const candidate = "Engineered distributed microservices using Python and Redis, improving latency by 35%.";
  const resumeSkills = ["Python", "Redis", "PostgreSQL"];

  const check = checkBulletHeuristics(orig, candidate, resumeSkills);
  assert.equal(check.valid, false);
  assert.ok(check.riskFlag.includes("fabricated-metric"));
  assert.ok(check.reasons.some((r) => r.includes("35%")));
});

test("Step 3.4: Heuristics detects fabricated metrics (dollar amounts)", () => {
  const orig = "Optimized AWS infrastructure and database queries.";
  const candidate = "Optimized AWS infrastructure and database queries, saving $50,000 annually.";
  const resumeSkills = ["AWS", "PostgreSQL"];

  const check = checkBulletHeuristics(orig, candidate, resumeSkills);
  assert.equal(check.valid, false);
  assert.ok(check.riskFlag.includes("fabricated-metric"));
  assert.ok(check.reasons.some((r) => r.includes("$50,000")));
});

test("Step 3.4: Heuristics detects unsupported tech not in resume", () => {
  const orig = "Implemented authentication workflows in Node.js and PostgreSQL.";
  const candidate = "Implemented distributed microservices in Rust and Kubernetes clusters.";
  const resumeSkills = ["Node.js", "PostgreSQL", "Python"];

  const check = checkBulletHeuristics(orig, candidate, resumeSkills);
  assert.equal(check.valid, false);
  assert.ok(check.riskFlag.includes("unsupported-skill"));
  assert.ok(check.reasons.some((r) => r.toLowerCase().includes("rust") || r.toLowerCase().includes("kubernetes")));
});

test("Step 3.4: Heuristics passes when rewrites only use resume skills and existing metrics", () => {
  const orig = "Optimized PostgreSQL queries, reducing latency by 40ms.";
  const candidate = "Engineered high-throughput PostgreSQL queries, reducing latency by 40ms.";
  const resumeSkills = ["PostgreSQL", "Python"];

  const check = checkBulletHeuristics(orig, candidate, resumeSkills);
  assert.equal(check.valid, true);
  assert.equal(check.riskFlag, "");
});

test("Step 3.4: Review Gate rejects incomplete decisions with 409 review_incomplete", async () => {
  const profile = await createCandidateProfile({
    candidate: { name: "Alex Mercer", email: "alex@example.com" },
    resume_raw: SAMPLE_RESUME,
  });

  const accepted = await createTailorRun({
    profile_id: profile.profile_id,
    job: SAMPLE_JOB,
  });

  const run = await waitForRunCompletion(accepted.run_id);
  assert.ok(run && run.tailoredResume);

  // Intentionally inject a risk flag on bullet b_0001 for test
  run.tailoredResume.tailoredExperience[0].bullets[0].riskFlag = "unsupported-skill";

  // Case A: Missing decision for bullet with risk flag
  await assert.rejects(
    async () => {
      await processDecisions(accepted.run_id, {
        schema_version: "1.0",
        decisions: [], // empty
        acknowledged_risk_flags: [],
      });
    },
    (err: unknown) => {
      assert.ok(err instanceof ReviewGateError);
      assert.equal(err.statusCode, 409);
      assert.equal(err.code, "review_incomplete");
      assert.ok((err.details as any)?.missing_bullet_ids?.includes("b_0001"));
      return true;
    }
  );

  // Case B: Decision present but risk flag NOT acknowledged
  await assert.rejects(
    async () => {
      await processDecisions(accepted.run_id, {
        schema_version: "1.0",
        decisions: [
          {
            bullet_id: "b_0001",
            action: "accept",
          },
        ],
        acknowledged_risk_flags: [], // did not acknowledge 'unsupported-skill'
      });
    },
    (err: unknown) => {
      assert.ok(err instanceof ReviewGateError);
      assert.equal(err.statusCode, 409);
      assert.equal(err.code, "review_incomplete");
      assert.ok((err.details as any)?.missing_bullet_ids?.includes("b_0001"));
      return true;
    }
  );
});

test("Step 3.4: Review Gate rejects unsupported user edits with 422 claims_unsupported", async () => {
  const profile = await createCandidateProfile({
    candidate: { name: "Alex Mercer", email: "alex@example.com" },
    resume_raw: SAMPLE_RESUME,
  });

  const accepted = await createTailorRun({
    profile_id: profile.profile_id,
    job: SAMPLE_JOB,
  });

  const run = await waitForRunCompletion(accepted.run_id);
  assert.ok(run && run.tailoredResume);

  const bullet = run.tailoredResume.tailoredExperience[0].bullets[0];

  await assert.rejects(
    async () => {
      await processDecisions(accepted.run_id, {
        schema_version: "1.0",
        decisions: [
          {
            bullet_id: bullet.bullet_id,
            action: "edit",
            final_text: "Fabricated revenue growth of 85% with Kubernetes.",
          },
        ],
        acknowledged_risk_flags: [bullet.riskFlag || ""].filter(Boolean),
      });
    },
    (err: unknown) => {
      assert.ok(err instanceof ReviewGateError);
      assert.equal(err.statusCode, 422);
      assert.equal(err.code, "claims_unsupported");
      assert.equal((err.details as any)?.bullet_id, bullet.bullet_id);
      return true;
    }
  );
});

test("Step 3.5: Evidence Ledger builder applies exact specification algorithm", () => {
  const resumeSkills = ["Python", "PostgreSQL", "Docker", "Redis"];
  const candidateName = "Alex Mercer";

  const allBullets = [
    {
      bullet_id: "b_0001",
      original: "Designed event streaming services in Python.",
      tailored: "Engineered scalable event streaming microservices in Python and Redis.",
      keywordsAddressed: ["Python", "Redis", "Kafka"],
      confidence: "high" as const,
      riskFlag: "",
      changeReason: "Aligned with job requirements",
    },
    {
      bullet_id: "b_0002",
      original: "Maintained PostgreSQL database instances.",
      tailored: "Administered high-availability Rust and Kubernetes clusters.",
      keywordsAddressed: ["Rust", "Kubernetes"],
      confidence: "low" as const,
      riskFlag: "unsupported-skill",
      changeReason: "Introduced ungrounded skills",
    },
    {
      bullet_id: "b_0003",
      original: "Built REST APIs with Docker.",
      tailored: "Built production REST APIs with Docker containers.",
      keywordsAddressed: ["Docker", "APIs"],
      confidence: "high" as const,
      riskFlag: "",
      changeReason: "Minor phrasing polish",
    },
  ];

  const decisions = [
    {
      bullet_id: "b_0001",
      action: "accept" as const,
    },
    {
      bullet_id: "b_0002",
      action: "revert" as const, // User reverted hallucinated bullet
    },
    {
      bullet_id: "b_0003",
      action: "edit" as const,
      final_text: "Built production REST APIs with Docker and Python.",
    },
  ];

  const gaps = [
    {
      name: "Rust",
      importance: "high" as const,
      jdEvidence: "Rust experience required",
      resumeEvidence: "",
      suggestedAction: "Study Rust fundamentals",
      canSafelyAdd: false, // Must become forbidden claim
    },
    {
      name: "AWS",
      importance: "medium" as const,
      jdEvidence: "AWS cloud experience",
      resumeEvidence: "Built on AWS ECS",
      suggestedAction: "Mention AWS ECS experience",
      canSafelyAdd: true,
    },
  ];

  const ledger = buildEvidenceLedger({
    candidateName,
    resumeSkills,
    allBullets,
    decisions,
    gaps,
    tailoredScore: 88,
    topMatches: ["Python", "Redis", "PostgreSQL"],
    topGaps: ["Rust"],
  });

  // Verify Ledger Schema
  assert.doesNotThrow(() => {
    EvidenceLedgerSchema.parse(ledger);
  });

  // 1. Check approved_claims
  assert.equal(ledger.approved_claims.length, 3);

  // Bullet 1 (accepted): text is tailored, skills is intersection of keywordsAddressed ∩ resumeSkills
  const claim1 = ledger.approved_claims.find((c) => c.text === allBullets[0].tailored)!;
  assert.ok(claim1);
  assert.equal(claim1.origin, "resume_accepted");
  // keywordsAddressed: ["Python", "Redis", "Kafka"] ∩ resumeSkills: ["Python", "PostgreSQL", "Docker", "Redis"] -> ["Python", "Redis"]
  assert.deepEqual(claim1.skills.sort(), ["Python", "Redis"].sort());

  // Bullet 2 (reverted): text is original, origin is resume_original, skills is empty
  const claim2 = ledger.approved_claims.find((c) => c.text === allBullets[1].original)!;
  assert.ok(claim2);
  assert.equal(claim2.origin, "resume_original");
  assert.deepEqual(claim2.skills, []);

  // Bullet 3 (edited): text is final_text, origin is user_edited
  const claim3 = ledger.approved_claims.find((c) => c.text === "Built production REST APIs with Docker and Python.")!;
  assert.ok(claim3);
  assert.equal(claim3.origin, "user_edited");

  // 2. Check forbidden_claims
  // Gaps where canSafelyAdd == false -> "Rust"
  assert.ok(ledger.forbidden_claims.some((f) => f.term.toLowerCase() === "rust"));
  // Terms introduced by reverted rewrites absent from resume -> "Kubernetes"
  assert.ok(ledger.forbidden_claims.some((f) => f.term.toLowerCase() === "kubernetes"));

  // 3. Check approved_skills contains resume skills
  for (const s of resumeSkills) {
    assert.ok(ledger.approved_skills.includes(s));
  }

  // 4. Check match_summary
  assert.equal(ledger.match_summary.tailored_score, 88);
  assert.deepEqual(ledger.match_summary.top_matches, ["Python", "Redis", "PostgreSQL"]);
  assert.deepEqual(ledger.match_summary.top_gaps, ["Rust"]);
});

test("Step 3.4 & 3.5: Full Review Gate flow succeeds, returning ledger and PDF URLs", async () => {
  const profile = await createCandidateProfile({
    candidate: { name: "Alex Mercer", email: "alex@example.com" },
    resume_raw: SAMPLE_RESUME,
  });

  const accepted = await createTailorRun({
    profile_id: profile.profile_id,
    job: SAMPLE_JOB,
  });

  const run = await waitForRunCompletion(accepted.run_id);
  assert.ok(run && run.tailoredResume);

  const bullets = run.tailoredResume.tailoredExperience.flatMap((e) => e.bullets);
  const decisions = bullets.map((b) => ({
    bullet_id: b.bullet_id,
    action: "accept" as const,
  }));

  const acknowledgedRiskFlags = Array.from(
    new Set(bullets.flatMap((b) => (b.riskFlag ? b.riskFlag.split(",").map((s) => s.trim()) : [])))
  );

  const response = await processDecisions(accepted.run_id, {
    schema_version: "1.0",
    decisions,
    acknowledged_risk_flags: acknowledgedRiskFlags,
  });

  assert.doesNotThrow(() => {
    DecisionsResponseSchema.parse(response);
  });

  assert.equal(response.run_id, accepted.run_id);
  assert.equal(response.job_id, SAMPLE_JOB.job_id);
  assert.equal(response.review_status, "complete");
  assert.ok(response.evidence_ledger);
  assert.ok(response.artifacts.tailored_pdf_url);
  assert.ok(response.artifacts.comparison_pdf_url);

  // Step 3.6: Verify server PDF caches exist
  const tailoredPdf = getCachedPdf(accepted.run_id, "tailored-resume.pdf");
  assert.ok(tailoredPdf);
  assert.ok(tailoredPdf.buffer.length > 0);
  assert.equal(tailoredPdf.contentType, "application/pdf");

  const comparisonPdf = getCachedPdf(accepted.run_id, "tailoring-comparison.pdf");
  assert.ok(comparisonPdf);
  assert.ok(comparisonPdf.buffer.length > 0);
  assert.equal(comparisonPdf.contentType, "application/pdf");
});

// ── Step 3.7: Contract Round-Trip Tests ──────────────────────────────────────

test("Step 3.7: Contract Round-Trip: TailoringRun Zod parse", () => {
  const sampleRun = {
    run_id: "run_8817a8109bfefc01",
    job_id: "job_0123456789abcdef",
    profile_id: "prof_a9018e8dfba10293",
    status: "success" as const,
    steps: {
      parse_resume: "cached",
      parse_jd: "ok",
      score_original: "ok",
      rewrite_bullets: "ok",
      gap_analysis: "ok",
      score_tailored: "ok",
    },
    jdProfile: {
      jobTitle: "Senior Backend Engineer",
      company: "Apex Platforms",
      requiredSkills: ["Python", "PostgreSQL"],
      preferredSkills: ["Rust", "Redis"],
      responsibilities: ["Build microservices"],
      qualifications: ["5+ years experience"],
      tools: ["Docker", "Git"],
      keywords: ["distributed systems", "APIs"],
      seniorityLevel: "senior" as const,
      domainSignals: ["High scale"],
      softSkills: ["Leadership"],
    },
    originalScore: {
      overallScore: 72,
      skillCoverageScore: 80,
      responsibilityAlignmentScore: 70,
      keywordScore: 65,
      seniorityScore: 75,
      criticalMissingRequirements: ["Rust"],
      explanation: "Good alignment with strong Python background.",
    },
    tailoredResume: {
      tailoredSummary: "Experienced engineer with distributed systems expertise.",
      tailoredSkills: ["Python", "PostgreSQL", "Docker", "Redis"],
      tailoredExperience: [
        {
          company: "CloudScale Inc.",
          title: "Senior Engineer",
          bullets: [
            {
              bullet_id: "b_0001",
              original: "Built backend APIs.",
              tailored: "Built high-throughput backend APIs with Python and PostgreSQL.",
              changeReason: "Highlighted stack",
              keywordsAddressed: ["Python", "PostgreSQL"],
              confidence: "high" as const,
              riskFlag: "",
            },
          ],
        },
      ],
    },
    tailoredScore: {
      overallScore: 89,
      skillCoverageScore: 92,
      responsibilityAlignmentScore: 88,
      keywordScore: 86,
      seniorityScore: 90,
      criticalMissingRequirements: [],
      explanation: "Tailored experience highlights distributed systems and API skills.",
    },
    gaps: [
      {
        name: "Rust",
        importance: "high" as const,
        jdEvidence: "Rust preferred",
        resumeEvidence: "",
        suggestedAction: "Complete Rust coursework",
        canSafelyAdd: false,
      },
    ],
    artifacts: {
      tailored_pdf_url: "/v1/tailor-runs/run_8817a8109bfefc01/files/tailored-resume.pdf",
      comparison_pdf_url: "/v1/tailor-runs/run_8817a8109bfefc01/files/tailoring-comparison.pdf",
    },
  };

  const jsonStr = JSON.stringify(sampleRun);
  const parsedObj = JSON.parse(jsonStr);
  const validated = TailoringRunSchema.parse(parsedObj);
  assert.equal(validated.run_id, sampleRun.run_id);
  assert.equal(validated.tailoredScore?.overallScore, 89);
  assert.equal(validated.tailoredResume?.tailoredExperience[0].bullets[0].bullet_id, "b_0001");
});

test("Step 3.7: Contract Round-Trip: DecisionsRequest Zod parse", () => {
  const sampleRequest = {
    schema_version: "1.0",
    decisions: [
      {
        bullet_id: "b_0001",
        action: "accept" as const,
      },
      {
        bullet_id: "b_0002",
        action: "revert" as const,
      },
      {
        bullet_id: "b_0003",
        action: "edit" as const,
        final_text: "Engineered scalable Python APIs.",
      },
    ],
    acknowledged_risk_flags: ["fabricated-metric"],
    acknowledged_at: "2026-10-26T12:00:00Z",
  };

  const jsonStr = JSON.stringify(sampleRequest);
  const parsedObj = JSON.parse(jsonStr);
  const validated = DecisionsRequestSchema.parse(parsedObj);
  assert.equal(validated.decisions.length, 3);
  assert.equal(validated.decisions[2].final_text, "Engineered scalable Python APIs.");
  assert.deepEqual(validated.acknowledged_risk_flags, ["fabricated-metric"]);
});

test("Step 3.7: Contract Round-Trip: EvidenceLedger Zod parse", () => {
  const sampleLedger = {
    ledger_version: "1.0",
    candidate_name: "Alex Mercer",
    approved_claims: [
      {
        claim_id: "c_1",
        text: "Engineered distributed streaming pipelines in Python.",
        source: "CloudScale Inc.",
        skills: ["Python", "Redis"],
        origin: "resume_accepted" as const,
      },
      {
        claim_id: "c_2",
        text: "Maintained PostgreSQL databases.",
        source: "CloudScale Inc.",
        skills: [],
        origin: "resume_original" as const,
      },
    ],
    approved_skills: ["Python", "Redis", "PostgreSQL", "Docker"],
    forbidden_claims: [
      {
        term: "Rust",
        reason: "Gap without evidence: Rust experience required",
      },
    ],
    match_summary: {
      tailored_score: 89,
      top_matches: ["Python", "PostgreSQL"],
      topGaps: ["Rust"],
    },
  };

  const jsonStr = JSON.stringify(sampleLedger);
  const parsedObj = JSON.parse(jsonStr);
  const validated = EvidenceLedgerSchema.parse(parsedObj);
  assert.equal(validated.candidate_name, "Alex Mercer");
  assert.equal(validated.approved_claims.length, 2);
  assert.equal(validated.approved_claims[1].origin, "resume_original");
  assert.equal(validated.forbidden_claims[0].term, "Rust");
});

// ── Step 3.7: LLM Output Cleaning Edge Cases ─────────────────────────────────

test("Step 3.7: LLM Output cleaning: strips markdown code fences correctly", () => {
  function cleanJsonText(raw: string): string {
    let clean = raw.trim();
    if (clean.startsWith("```json")) {
      clean = clean.replace(/^```json\s*/, "").replace(/\s*```$/, "");
    } else if (clean.startsWith("```")) {
      clean = clean.replace(/^```\s*/, "").replace(/\s*```$/, "");
    }
    return clean.trim();
  }

  const fencedJson = "```json\n{\n  \"match_score\": 85\n}\n```";
  const genericFenced = "```\n{\n  \"match_score\": 90\n}\n```";
  const rawJson = "{\n  \"match_score\": 75\n}";

  assert.equal(JSON.parse(cleanJsonText(fencedJson)).match_score, 85);
  assert.equal(JSON.parse(cleanJsonText(genericFenced)).match_score, 90);
  assert.equal(JSON.parse(cleanJsonText(rawJson)).match_score, 75);
});

// ── HTTP Route Handler Integration Tests ─────────────────────────────────────

import { NextRequest } from "next/server";
import { GET as handleHealthz } from "../app/healthz/route.js";
import { POST as handlePostProfiles } from "../app/v1/profiles/route.js";
import { GET as handleGetProfile } from "../app/v1/profiles/[id]/route.js";
import { POST as handlePostMatch } from "../app/v1/match/route.js";
import { POST as handlePostTailorRuns } from "../app/v1/tailor-runs/route.js";
import { GET as handleGetTailorRunRoute } from "../app/v1/tailor-runs/[id]/route.js";
import { POST as handlePostDecisions } from "../app/v1/tailor-runs/[id]/decisions/route.js";
import { GET as handleGetFile } from "../app/v1/tailor-runs/[id]/files/[filename]/route.js";
import { POST as handleLegacyTailorRun } from "../app/api/tailor-run/route.js";
import { POST as handleLegacyHistorySave } from "../app/api/history/save/route.js";
import { GET as handleLegacyRunGet } from "../app/api/run/[id]/route.js";

const TEST_SERVICE_TOKEN = process.env.SERVICE_TOKEN || "dev_service_token";
const TEST_AUTH_HEADERS = { Authorization: `Bearer ${TEST_SERVICE_TOKEN}` };

test("HTTP Route: SERVICE_TOKEN auth rejects missing/invalid/prod-unconfigured tokens with 401 and keeps /healthz open", async () => {
  // Health check remains accessible without auth
  const healthRes = await handleHealthz();
  assert.equal(healthRes.status, 200);

  // Missing Authorization header -> 401 on all /v1/* and /api/* routes
  const protectedCalls = [
    () => handlePostProfiles(new NextRequest("http://localhost/v1/profiles", { method: "POST", body: "{}" })),
    () => handleGetProfile(new NextRequest("http://localhost/v1/profiles/prof_1"), { params: { id: "prof_1" } }),
    () => handlePostMatch(new NextRequest("http://localhost/v1/match", { method: "POST", body: "{}" })),
    () => handlePostTailorRuns(new NextRequest("http://localhost/v1/tailor-runs", { method: "POST", body: "{}" })),
    () => handleGetTailorRunRoute(new NextRequest("http://localhost/v1/tailor-runs/run_1"), { params: { id: "run_1" } }),
    () => handlePostDecisions(new NextRequest("http://localhost/v1/tailor-runs/run_1/decisions", { method: "POST", body: "{}" }), { params: { id: "run_1" } }),
    () => handleGetFile(new NextRequest("http://localhost/v1/tailor-runs/run_1/files/tailored-resume.pdf"), { params: { id: "run_1", filename: "tailored-resume.pdf" } }),
    () => handleLegacyTailorRun(new NextRequest("http://localhost/api/tailor-run?step=1", { method: "POST", body: "{}" })),
    () => handleLegacyHistorySave(new NextRequest("http://localhost/api/history/save", { method: "POST", body: "{}" })),
    () => handleLegacyRunGet(new NextRequest("http://localhost/api/run/run_1"), { params: { id: "run_1" } }),
  ];

  for (const call of protectedCalls) {
    const res = await call();
    assert.equal(res.status, 401);
  }

  // Invalid Bearer token -> 401
  const badRes = await handlePostMatch(
    new NextRequest("http://localhost/v1/match", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer invalid_secret" },
      body: "{}",
    })
  );
  assert.equal(badRes.status, 401);

  // Production fails closed when SERVICE_TOKEN is missing or placeholder
  const prevNodeEnv = process.env.NODE_ENV;
  const prevToken = process.env.SERVICE_TOKEN;
  try {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    delete process.env.SERVICE_TOKEN;
    const unconfiguredRes = await handlePostMatch(
      new NextRequest("http://localhost/v1/match", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer dev_service_token" },
        body: "{}",
      })
    );
    assert.equal(unconfiguredRes.status, 401);

    process.env.SERVICE_TOKEN = "dev_service_token";
    const placeholderRes = await handlePostMatch(
      new NextRequest("http://localhost/v1/match", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer dev_service_token" },
        body: "{}",
      })
    );
    assert.equal(placeholderRes.status, 401);
  } finally {
    (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
    if (prevToken === undefined) {
      delete process.env.SERVICE_TOKEN;
    } else {
      process.env.SERVICE_TOKEN = prevToken;
    }
  }
});

test("HTTP Route: POST /v1/profiles and GET /v1/profiles/[id]", async () => {
  // 1. Valid profile creation
  const postReq = new NextRequest("http://localhost/v1/profiles", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...TEST_AUTH_HEADERS },
    body: JSON.stringify({
      candidate: { name: "Alex Mercer", email: "alex@example.com" },
      resume_raw: SAMPLE_RESUME,
      target_roles: ["Backend Engineer"],
    }),
  });

  const postRes = await handlePostProfiles(postReq);
  assert.equal(postRes.status, 201);
  const created = await postRes.json();
  assert.ok(created.profile_id);

  // 2. Invalid profile creation (too short resume_raw)
  const invalidReq = new NextRequest("http://localhost/v1/profiles", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...TEST_AUTH_HEADERS },
    body: JSON.stringify({
      candidate: { name: "Alex Mercer", email: "alex@example.com" },
      resume_raw: "short",
    }),
  });
  const invalidRes = await handlePostProfiles(invalidReq);
  assert.equal(invalidRes.status, 422);

  // 3. GET existing profile
  const getReq = new NextRequest(`http://localhost/v1/profiles/${created.profile_id}`, {
    headers: TEST_AUTH_HEADERS,
  });
  const getRes = await handleGetProfile(getReq, { params: { id: created.profile_id } });
  assert.equal(getRes.status, 200);
  const fetched = await getRes.json();
  assert.equal(fetched.profile_id, created.profile_id);

  // 4. GET non-existent profile
  const notFoundReq = new NextRequest("http://localhost/v1/profiles/prof_nonexistent", {
    headers: TEST_AUTH_HEADERS,
  });
  const notFoundRes = await handleGetProfile(notFoundReq, { params: { id: "prof_nonexistent" } });
  assert.equal(notFoundRes.status, 404);
});

test("HTTP Route: POST /v1/match", async () => {
  const profile = await createCandidateProfile({
    candidate: { name: "Alex Mercer", email: "alex@example.com" },
    resume_raw: SAMPLE_RESUME,
  });

  const matchReq = new NextRequest("http://localhost/v1/match", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...TEST_AUTH_HEADERS },
    body: JSON.stringify({
      schema_version: "1.0",
      profile_id: profile.profile_id,
      jobs: [SAMPLE_JOB],
    }),
  });

  const matchRes = await handlePostMatch(matchReq);
  assert.equal(matchRes.status, 200);
  const body = await matchRes.json();
  assert.equal(body.results.length, 1);
  assert.equal(body.results[0].job_id, SAMPLE_JOB.job_id);
});

test("HTTP Route: Full Tailoring Run lifecycle (POST run -> GET run -> POST decisions -> GET file)", async () => {
  const profile = await createCandidateProfile({
    candidate: { name: "Alex Mercer", email: "alex@example.com" },
    resume_raw: SAMPLE_RESUME,
  });

  // 1. POST /v1/tailor-runs -> 202 Accepted
  const runReq = new NextRequest("http://localhost/v1/tailor-runs", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...TEST_AUTH_HEADERS },
    body: JSON.stringify({
      schema_version: "1.0",
      profile_id: profile.profile_id,
      job: SAMPLE_JOB,
    }),
  });

  const runRes = await handlePostTailorRuns(runReq);
  assert.equal(runRes.status, 202);
  const accepted = await runRes.json();
  assert.ok(accepted.run_id);
  assert.ok(accepted.task_id);

  // Wait for background completion
  await waitForRunCompletion(accepted.run_id);

  // 2. GET /v1/tailor-runs/[id] -> 200 OK
  const getRunReq = new NextRequest(`http://localhost/v1/tailor-runs/${accepted.run_id}`, {
    headers: TEST_AUTH_HEADERS,
  });
  const getRunRes = await handleGetTailorRunRoute(getRunReq, { params: { id: accepted.run_id } });
  assert.equal(getRunRes.status, 200);
  const runData = await getRunRes.json();
  assert.equal(runData.run_id, accepted.run_id);

  // 3. POST /v1/tailor-runs/[id]/decisions with unacknowledged risk flag -> 409
  // Artificially inject a risk flag in the cached run
  const runInCache = await getTailorRun(accepted.run_id);
  runInCache!.tailoredResume!.tailoredExperience[0].bullets[0].riskFlag = "unsupported-skill";
  const incompleteReq = new NextRequest(`http://localhost/v1/tailor-runs/${accepted.run_id}/decisions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...TEST_AUTH_HEADERS },
    body: JSON.stringify({
      schema_version: "1.0",
      decisions: [],
      acknowledged_risk_flags: [],
    }),
  });
  const incompleteRes = await handlePostDecisions(incompleteReq, { params: { id: accepted.run_id } });
  assert.equal(incompleteRes.status, 409);

  // 4. POST decisions with complete decisions -> 200 OK
  const allBullets = runData.tailoredResume.tailoredExperience.flatMap((e: any) => e.bullets);
  const completeDecisions = allBullets.map((b: any) => ({
    bullet_id: b.bullet_id,
    action: "accept",
  }));
  const completeReq = new NextRequest(`http://localhost/v1/tailor-runs/${accepted.run_id}/decisions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...TEST_AUTH_HEADERS },
    body: JSON.stringify({
      schema_version: "1.0",
      decisions: completeDecisions,
      acknowledged_risk_flags: ["unsupported-skill"],
    }),
  });
  const completeRes = await handlePostDecisions(completeReq, { params: { id: accepted.run_id } });
  assert.equal(completeRes.status, 200);
  const decisionResult = await completeRes.json();
  assert.equal(decisionResult.review_status, "complete");
  assert.ok(decisionResult.evidence_ledger);

  // 5. GET /v1/tailor-runs/[id]/files/[filename] -> 200 application/pdf
  const fileReq = new NextRequest(`http://localhost/v1/tailor-runs/${accepted.run_id}/files/tailored-resume.pdf`, {
    headers: TEST_AUTH_HEADERS,
  });
  const fileRes = await handleGetFile(fileReq, {
    params: { id: accepted.run_id, filename: "tailored-resume.pdf" },
  });
  assert.equal(fileRes.status, 200);
  assert.equal(fileRes.headers.get("content-type"), "application/pdf");

  const compReq = new NextRequest(`http://localhost/v1/tailor-runs/${accepted.run_id}/files/comparison.pdf`, {
    headers: TEST_AUTH_HEADERS,
  });
  const compRes = await handleGetFile(compReq, {
    params: { id: accepted.run_id, filename: "comparison.pdf" },
  });
  assert.equal(compRes.status, 200);
  assert.equal(compRes.headers.get("content-type"), "application/pdf");
});

test("SEC-02: PDF export storage stays outside public/ and rejects path traversal & unapproved filenames", async () => {
  const { resolveExportBaseDir } = await import("../lib/pdf-server.js");
  const baseDir = resolveExportBaseDir();
  assert.ok(!baseDir.includes(`${path.sep}public${path.sep}exports`), "Export base dir must be outside public/");

  // Direct helper checks
  assert.equal(getCachedPdf("../etc", "tailored-resume.pdf"), null);
  assert.equal(getCachedPdf("run_0123abcd", "../.env"), null);
  assert.equal(getCachedPdf("run_0123abcd", "arbitrary.pdf"), null);
  assert.equal(getCachedPdf("invalid_id", "tailored-resume.pdf"), null);

  // Route handler checks
  const traversalCases = [
    { id: "../etc", filename: "tailored-resume.pdf" },
    { id: "run_0123abcd", filename: "../.env" },
    { id: "run_0123abcd", filename: "../../package.json" },
    { id: "run_0123abcd", filename: "tailored.pdf" },
    { id: "bad_run", filename: "comparison.pdf" },
  ];

  for (const tc of traversalCases) {
    const req = new NextRequest(`http://localhost/v1/tailor-runs/${tc.id}/files/${tc.filename}`, {
      headers: TEST_AUTH_HEADERS,
    });
    const res = await handleGetFile(req, { params: tc });
    assert.equal(res.status, 400, `Expected 400 for id=${tc.id}, filename=${tc.filename}`);
  }
});

test("BUG-02 & BUG-04: Zod v3 alignment enables callGroq ZodError retry feedback, enforces PROFILE_ID_REGEX, and returns 500 on save failure", async () => {
  const { callGroq } = await import("../lib/groq.js");
  const { db } = await import("../lib/db.js");

  // 1. ZodError identity matches across services/tailoring and @copilot/contracts
  try {
    ResumeProfileSchemaFromContracts.parse({});
  } catch (err) {
    assert.ok(err instanceof ZodError, "Contract ZodError must match tailoring ZodError (both Zod v3)");
    assert.ok(err instanceof z.ZodError);
  }

  // 2. callGroq injects CORRECTION NEEDED prompt when @copilot/contracts schema rejects attempt 1
  const capturedPrompts: string[] = [];
  let callCount = 0;
  const fakeClient = {
    chat: {
      completions: {
        create: async (args: any) => {
          callCount++;
          capturedPrompts.push(args.messages?.[1]?.content || "");
          if (callCount === 1) {
            return { choices: [{ message: { content: JSON.stringify({ invalidField: true }) } }] };
          }
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    overallScore: 80,
                    skillCoverageScore: 80,
                    responsibilityAlignmentScore: 80,
                    keywordScore: 80,
                    seniorityScore: 80,
                    criticalMissingRequirements: [],
                    explanation: "Strong fit.",
                  }),
                },
              },
            ],
          };
        },
      },
    },
  } as any;

  const { MatchScoreSchema } = await import("@copilot/contracts");
  const validated = await callGroq("sys", "user prompt", MatchScoreSchema, {
    maxRetries: 2,
    client: fakeClient,
  });
  assert.equal(callCount, 2);
  assert.equal(validated.overallScore, 80);
  assert.ok(
    capturedPrompts[1].includes("[CORRECTION NEEDED"),
    "Second attempt must include Zod correction prompt"
  );

  // 3. POST /v1/profiles rejects malformed profile_id per PROFILE_ID_REGEX
  const badProfileReq = new NextRequest("http://localhost/v1/profiles", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...TEST_AUTH_HEADERS },
    body: JSON.stringify({
      profile_id: "bad_profile_id_format",
      candidate: { name: "Alex Mercer", email: "alex@example.com" },
      resume_raw: SAMPLE_RESUME,
    }),
  });
  const badProfileRes = await handlePostProfiles(badProfileReq);
  assert.equal(badProfileRes.status, 422);

  // 4. POST /api/history/save returns HTTP 500 on unexpected DB errors
  const { getPrisma } = await import("../lib/db.js");
  await getPrisma();
  const prevGlobalPrisma = (globalThis as any).prisma;
  (globalThis as any).prisma = {
    tailoringRunRecord: {
      create: async () => {
        throw new Error("unexpected database write error");
      },
    },
  };
  try {
    const saveRes = await handleLegacyHistorySave(
      new NextRequest("http://localhost/api/history/save", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...TEST_AUTH_HEADERS },
        body: JSON.stringify({ run: { id: "run_1", jdProfile: {} } }),
      })
    );
    assert.equal(saveRes.status, 500);
  } finally {
    (globalThis as any).prisma = prevGlobalPrisma;
  }
});

test("Heuristics flag fabricated peer/teammate collaboration claims on solo project bullets", async () => {
  const { checkBulletHeuristics } = await import("../lib/heuristics.js");
  const orig = "Built an end-to-end classification pipeline on 5,000+ hearing-test records using Gaussian Naive Bayes.";
  const fabricated = "Designed a classification pipeline collaborating with peers and teammates on 5,000+ hearing-test records.";
  const honest = "Built an end-to-end classification pipeline on 5,000+ hearing-test records using Gaussian Naive Bayes and Scikit-learn.";

  const badRes = checkBulletHeuristics(orig, fabricated, ["Python", "Scikit-learn", "Gaussian Naive Bayes"]);
  assert.equal(badRes.valid, false);
  assert.ok(badRes.riskFlag.includes("unverified-collaboration"));

  const okRes = checkBulletHeuristics(orig, honest, ["Python", "Scikit-learn", "Gaussian Naive Bayes"]);
  assert.equal(okRes.valid, true);
  assert.equal(okRes.riskFlag, "");
});

test("matchJobs cache separates jobs sharing a job_id when title or description changes", async () => {
  const { matchJobs: runMatchJobs, createCandidateProfile: createProf } = await import("../lib/orchestrator.js");
  const prof = await createProf({
    candidate: { name: "Cache Tester", email: "cache@example.com" },
    resume_raw: SAMPLE_RESUME,
    resume_format: "text",
  });

  const sharedJobId = "job_cache_collision_check";
  const m1 = await runMatchJobs({
    schema_version: "1.0",
    profile_id: prof.profile_id,
    jobs: [
      {
        job_id: sharedJobId,
        title: "Senior Python Backend Engineer",
        company: "Acme",
        description: "Requires Python, FastAPI, PostgreSQL, TypeScript, React, Docker.",
      },
    ],
  });
  const m2 = await runMatchJobs({
    schema_version: "1.0",
    profile_id: prof.profile_id,
    jobs: [
      {
        job_id: sharedJobId,
        title: "Rust Embedded Firmware Lead",
        company: "Acme",
        description: "Requires Rust, Embedded C, RTOS, VHDL, Verilog, FPGA.",
      },
    ],
  });

  assert.notEqual(
    m1.results[0].match_score,
    m2.results[0].match_score,
    "Same job_id with different JD content must not return stale cached score"
  );
  assert.ok(m1.results[0].match_score > m2.results[0].match_score);
});

test("callGroq recovers from 400 json_validate_failed without response_format and respects model 429 cooldown", async () => {
  const { callGroq } = await import("../lib/groq.js");
  const { MatchScoreSchema } = await import("@copilot/contracts");

  const seenRequests: Array<{ model: string; hasResponseFormat: boolean; maxTokens: number }> = [];
  let attemptIdx = 0;
  const fakeClient = {
    chat: {
      completions: {
        create: async (args: any) => {
          attemptIdx++;
          seenRequests.push({
            model: args.model,
            hasResponseFormat: Boolean(args.response_format),
            maxTokens: args.max_tokens,
          });
          if (attemptIdx === 1) {
            const err = new Error("400 json_validate_failed: Failed to generate JSON") as Error & { status?: number };
            err.status = 400;
            throw err;
          }
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    overallScore: 84,
                    skillCoverageScore: 85,
                    responsibilityAlignmentScore: 80,
                    keywordScore: 85,
                    seniorityScore: 85,
                    criticalMissingRequirements: [],
                    explanation: "Recovered without response_format.",
                  }),
                },
              },
            ],
          };
        },
      },
    },
  } as any;

  const recovered = await callGroq("sys", "user prompt", MatchScoreSchema, {
    model: "openai/gpt-oss-120b",
    maxTokens: 2048,
    maxRetries: 2,
    client: fakeClient,
  });
  assert.equal(recovered.overallScore, 84);
  assert.equal(seenRequests.length, 2);
  assert.equal(seenRequests[0].hasResponseFormat, true);
  assert.equal(seenRequests[0].maxTokens, 4096);
  assert.equal(seenRequests[1].hasResponseFormat, false);

  // Per-model 429 switches immediately to healthy fallback model without sleeping
  const modelOrder: string[] = [];
  const rateLimitClient = {
    chat: {
      completions: {
        create: async (args: any) => {
          modelOrder.push(args.model);
          if (args.model === "test-rate-limited-model") {
            const err = new Error("Rate limit reached (TPD)") as Error & { status?: number };
            err.status = 429;
            throw err;
          }
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    overallScore: 78,
                    skillCoverageScore: 80,
                    responsibilityAlignmentScore: 75,
                    keywordScore: 78,
                    seniorityScore: 80,
                    criticalMissingRequirements: [],
                    explanation: "Fallback model succeeded.",
                  }),
                },
              },
            ],
          };
        },
      },
    },
  } as any;

  const fallbackRes = await callGroq("sys", "user prompt", MatchScoreSchema, {
    model: "test-rate-limited-model",
    client: rateLimitClient,
  });
  assert.equal(fallbackRes.overallScore, 78);
  assert.deepEqual(modelOrder, ["test-rate-limited-model", "openai/gpt-oss-120b"]);
});

test("resolveExportBaseDir falls back to writable var/exports when FILE_STORAGE_PATH is unwritable", async () => {
  const { resolveExportBaseDir } = await import("../lib/pdf-server.js");
  const prevStorage = process.env.FILE_STORAGE_PATH;
  try {
    process.env.FILE_STORAGE_PATH = "/dev/null/unwritable_exports";
    const resolved = resolveExportBaseDir();
    assert.ok(resolved.endsWith(path.join("var", "exports")), `Unexpected resolved path: ${resolved}`);
  } finally {
    if (prevStorage === undefined) delete process.env.FILE_STORAGE_PATH;
    else process.env.FILE_STORAGE_PATH = prevStorage;
  }
});

test("GET /v1/tailor-runs/[id]/files/[filename] regenerates PDF from tailoring_runs when cache is cleared", async () => {
  const profile = await createCandidateProfile({
    candidate: { name: "Harsh Yadav", email: "harsh@example.com" },
    resume_raw: SAMPLE_RESUME,
  });
  const runReq = new NextRequest("http://localhost/v1/tailor-runs", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...TEST_AUTH_HEADERS },
    body: JSON.stringify({
      schema_version: "1.0",
      profile_id: profile.profile_id,
      job: SAMPLE_JOB,
    }),
  });
  const runRes = await handlePostTailorRuns(runReq);
  assert.equal(runRes.status, 202);
  const { run_id } = await runRes.json();
  await waitForRunCompletion(run_id);

  const { clearCachedPdf, getCachedPdf: checkCached } = await import("../lib/pdf-server.js");
  clearCachedPdf(run_id);
  assert.equal(checkCached(run_id, "tailored-resume.pdf"), null);

  const regenReq = new NextRequest(`http://localhost/v1/tailor-runs/${run_id}/files/tailored-resume.pdf`, {
    headers: TEST_AUTH_HEADERS,
  });
  const regenRes = await handleGetFile(regenReq, {
    params: { id: run_id, filename: "tailored-resume.pdf" },
  });
  assert.equal(regenRes.status, 200);
  assert.equal(regenRes.headers.get("content-type"), "application/pdf");
  const buf = Buffer.from(await regenRes.arrayBuffer());
  assert.ok(buf.slice(0, 4).toString("utf8") === "%PDF", "Regenerated file must be valid PDF bytes");
});


