/**
 * services/tailoring/lib/prompts/quick-match.ts
 *
 * Fast shortlist pre-scorer prompt.
 * Evaluates candidate profile vs a job listing in one small JSON call.
 */

import { z } from "zod";

export const QuickMatchOutputSchema = z.object({
  match_score: z.number().min(0).max(100),
  top_matches: z.array(z.string()).default([]),
  top_gaps: z.array(z.string()).default([]),
  explanation: z.string(),
});

export type QuickMatchOutput = z.infer<typeof QuickMatchOutputSchema>;

export const QUICK_MATCH_SYSTEM_PROMPT = `You are an expert recruiter and hiring screener.
Given a candidate profile and a target job listing, evaluate the candidate's fit quickly and objectively.

Return a JSON object with:
- "match_score": an integer from 0 to 100 representing overall alignment
- "top_matches": array of 2 to 4 strongest matching skills, experiences, or qualification overlaps
- "top_gaps": array of 1 to 3 critical missing requirements or skill gaps
- "explanation": concise 1-2 sentence assessment explaining the score

Scoring benchmarks:
- 85-100: Exceptional match, meets almost all required and preferred skills
- 70-84: Strong match, meets all core requirements with minor gaps
- 50-69: Moderate match, transferable experience but notable gaps in key requirements
- 0-49: Weak match, missing critical prerequisites

Respond ONLY with valid JSON. No markdown fences, no explanation text outside the JSON.`;

export function buildQuickMatchUserPrompt(
  candidateSummary: string,
  candidateSkills: string[],
  jobTitle: string,
  company: string,
  jobDescription: string
): string {
  // Truncate JD to 1500 chars to keep the LLM call small, fast, and token-efficient
  const truncatedJD = (jobDescription || "").slice(0, 1500);

  return `Candidate Summary:
${candidateSummary || "Experienced software engineer"}

Candidate Skills:
${candidateSkills.join(", ") || "General software development"}

Target Job:
Role: ${jobTitle}
Company: ${company}

Job Description:
${truncatedJD}`;
}
