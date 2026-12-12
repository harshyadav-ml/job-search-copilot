/**
 * services/tailoring/lib/evidence.ts
 *
 * Evidence Ledger Builder.
 * Implements Step 3.5 of Tailoring Specification.
 *
 * Algorithm:
 * approved_claims = for each bullet with action in {accept, edit}:
 *                     { claim_id, text: final or tailored, skills: keywordsAddressed ∩ resume skills, source, origin }
 *                   for each reverted bullet:
 *                     { claim_id, text: original, skills: [], source, origin: "resume_original" }
 * approved_skills = resumeProfile.skills ∪ skills inferred from approved claims
 * forbidden_claims = gaps where canSafelyAdd == false
 *                    ∪ terms introduced by reverted/rejected rewrites that are absent from the resume
 * match_summary   = { tailored_score, top_matches, top_gaps }
 */

import {
  type ApprovedClaim,
  type BulletDecision,
  type EvidenceLedger,
  type ForbiddenClaim,
  type ResumeGap,
  type TailoredExperienceEntry,
  type RewrittenBullet,
} from "@copilot/contracts";
import { KNOWN_TECH_LEXICON } from "./heuristics";

export interface BuildEvidenceLedgerParams {
  candidateName: string;
  resumeSkills: string[];
  tailoredExperience?: TailoredExperienceEntry[];
  allBullets?: RewrittenBullet[];
  decisions: BulletDecision[];
  gaps: ResumeGap[];
  tailoredScore: number;
  topMatches?: string[];
  topGaps?: string[];
}

export function buildEvidenceLedger(params: BuildEvidenceLedgerParams): EvidenceLedger {
  const {
    candidateName,
    resumeSkills = [],
    tailoredExperience = [],
    allBullets = [],
    decisions = [],
    gaps = [],
    tailoredScore = 0,
    topMatches = [],
    topGaps = [],
  } = params;

  const experienceList: TailoredExperienceEntry[] =
    tailoredExperience && tailoredExperience.length > 0
      ? tailoredExperience
      : allBullets && allBullets.length > 0
      ? [{ company: "Experience", title: "Role", bullets: allBullets }]
      : [];

  const resumeSkillsNorm = new Set(
    resumeSkills.map((s) => s.toLowerCase().trim()).filter(Boolean)
  );

  const decisionsMap = new Map<string, BulletDecision>();
  for (const d of decisions) {
    decisionsMap.set(d.bullet_id, d);
  }

  const approvedClaims: ApprovedClaim[] = [];
  const forbiddenClaimsMap = new Map<string, string>();
  const approvedSkillsSet = new Set<string>(resumeSkills);

  let claimIndex = 1;

  for (const exp of experienceList) {
    const company = exp.company || "Experience";
    for (const bullet of exp.bullets || []) {
      const bulletId = bullet.bullet_id;
      const decision = decisionsMap.get(bulletId);
      const action = decision ? decision.action : "accept";
      const claimId = `c_${claimIndex++}`;

      if (action === "revert") {
        // Reverted bullet: use original text, origin: resume_original, skills: []
        approvedClaims.push({
          claim_id: claimId,
          text: bullet.original,
          source: company,
          skills: [],
          origin: "resume_original",
        });

        // Any new skills/tech in bullet.tailored that are NOT in resume or original become forbidden claims
        const origTokens = new Set(
          (bullet.original || "")
            .toLowerCase()
            .split(/[^a-z0-9.+_-]+/)
            .filter(Boolean)
        );
        const tailoredTokens = (bullet.tailored || "")
          .toLowerCase()
          .split(/[^a-z0-9.+_-]+/)
          .filter(Boolean);

        for (const token of tailoredTokens) {
          if (
            KNOWN_TECH_LEXICON.has(token) &&
            !origTokens.has(token) &&
            !resumeSkillsNorm.has(token)
          ) {
            if (!forbiddenClaimsMap.has(token)) {
              forbiddenClaimsMap.set(
                token,
                `Introduced in reverted bullet rewrite for ${company} and absent from original resume`
              );
            }
          }
        }
      } else if (action === "edit") {
        const text = (decision?.final_text?.trim() || bullet.tailored || "").trim();
        const textLower = text.toLowerCase();
        // Verify that claimed skills for this edited bullet actually appear in final_text (or resumeSkills used in the edit)
        const skillsIntersection = (bullet.keywordsAddressed || []).filter(
          (kw) => resumeSkillsNorm.has(kw.toLowerCase().trim()) && textLower.includes(kw.toLowerCase().trim())
        );

        approvedClaims.push({
          claim_id: claimId,
          text,
          source: company,
          skills: skillsIntersection,
          origin: "user_edited",
        });

        for (const sk of skillsIntersection) {
          approvedSkillsSet.add(sk);
        }
      } else {
        // Action: accept
        const text = bullet.tailored;
        const skillsIntersection = (bullet.keywordsAddressed || []).filter((kw) =>
          resumeSkillsNorm.has(kw.toLowerCase().trim())
        );

        approvedClaims.push({
          claim_id: claimId,
          text,
          source: company,
          skills: skillsIntersection,
          origin: "resume_accepted",
        });

        for (const sk of skillsIntersection) {
          approvedSkillsSet.add(sk);
        }
      }
    }
  }

  // Forbidden claims from gaps where canSafelyAdd == false
  for (const gap of gaps) {
    if (gap.canSafelyAdd === false) {
      if (!forbiddenClaimsMap.has(gap.name)) {
        forbiddenClaimsMap.set(
          gap.name,
          `Unsupported skill gap: ${gap.jdEvidence || gap.suggestedAction || "Cannot safely add to profile"}`
        );
      }
    }
  }

  const forbiddenClaims: ForbiddenClaim[] = Array.from(forbiddenClaimsMap.entries()).map(
    ([term, reason]) => ({
      term,
      reason,
    })
  );

  return {
    ledger_version: "1.0",
    candidate_name: candidateName || "Candidate",
    approved_claims: approvedClaims,
    approved_skills: Array.from(approvedSkillsSet),
    forbidden_claims: forbiddenClaims,
    match_summary: {
      tailored_score: tailoredScore,
      top_matches: topMatches,
      top_gaps: topGaps,
    },
  };
}
