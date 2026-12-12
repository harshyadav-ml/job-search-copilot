/**
 * services/tailoring/lib/heuristics.ts
 *
 * Unsupported-Claim Detection Heuristics.
 * Implements Step 3.4 and Section 4.5 of Tailoring Specification.
 *
 * Checks for:
 * 1. Fabricated metrics (% not in original)
 * 2. Fabricated financial amounts ($ not in original)
 * 3. Unsupported technical skills/tools (tech not in original or resumeSkills)
 * 4. Fabricated proper nouns/organizations
 */

// Curated list of known technical terms and frameworks
export const KNOWN_TECH_LEXICON = new Set([
  "react", "angular", "vue", "svelte", "nextjs", "next.js", "nuxt", "gatsby",
  "node", "nodejs", "node.js", "express", "fastapi", "django", "flask", "rails", "spring",
  "python", "javascript", "typescript", "golang", "go", "rust", "c++", "c#", "java", "ruby", "php", "scala",
  "sql", "postgresql", "postgres", "mysql", "mongodb", "redis", "cassandra", "dynamodb", "elasticsearch",
  "docker", "kubernetes", "k8s", "terraform", "ansible", "helm", "jenkins", "argocd",
  "aws", "gcp", "azure", "serverless", "lambda", "graphql", "grpc", "rest", "kafka", "rabbitmq",
  "pytorch", "tensorflow", "keras", "scikit-learn", "pandas", "numpy", "matplotlib", "seaborn",
  "jupyter", "colab", "airflow", "spark", "hadoop", "roc-auc",
  "snowflake", "databricks", "dbt", "tableau", "looker", "powerbi",
  "linux", "bash", "git", "github", "ci/cd", "ci-cd"
]);

const COMMON_STOP_WORDS = new Set([
  "the", "a", "an", "and", "or", "but", "in", "on", "at", "to", "for", "of", "with", "by", "as",
  "built", "led", "developed", "created", "designed", "implemented", "managed", "scaled", "improved",
  "reduced", "increased", "optimized", "collaborated", "worked", "delivered", "maintained", "achieved",
  "engineered", "architected", "deployed", "automated", "spearheaded", "oversaw", "resolved", "evaluated",
  "team", "system", "service", "application", "platform", "pipeline", "infrastructure", "feature",
  "project", "codebase", "architecture", "performance", "scalability", "reliability", "efficiency",
  "high", "new", "key", "core", "critical", "major", "complex", "robust", "scalable", "secure",
  "gaussian", "naive", "bayes", "chebyshev", "metric", "classifier", "inequality", "z-score", "roc-auc",
  "f1-score", "regression", "classification", "clustering", "supervised", "unsupervised"
]);

function normalizeTerm(term: string): string {
  return term.toLowerCase().replace(/[^a-z0-9.+/_-]/g, "").trim();
}

export interface HeuristicResult {
  valid: boolean;
  riskFlag: string;
  reasons: string[];
}

/**
 * Validates a candidate rewritten or edited bullet against the original bullet text
 * and the candidate's existing resume skills.
 */
export function checkBulletHeuristics(
  original: string,
  candidateText: string,
  resumeSkills: string[] = []
): HeuristicResult {
  const reasons: string[] = [];
  const riskFlags: string[] = [];

  const originalClean = original || "";
  const candidateClean = candidateText || "";

  // 1. Check for fabricated percentages (\d+%)
  const origPcts = new Set(originalClean.match(/\b\d+(?:\.\d+)?%/g) || []);
  const candPcts = candidateClean.match(/\b\d+(?:\.\d+)?%/g) || [];
  for (const pct of candPcts) {
    if (!origPcts.has(pct)) {
      riskFlags.push("fabricated-metric");
      reasons.push(`Added percentage not in original bullet: "${pct}"`);
      break;
    }
  }

  // 2. Check for fabricated currency amounts (\$...)
  const origCurrencies = new Set(
    (originalClean.match(/\$[\d,]+(?:\.\d+)?(?:\s*[kKmMbB])?\b/g) || []).map((s) => s.toLowerCase().replace(/\s+/g, ""))
  );
  const candCurrencies = (candidateClean.match(/\$[\d,]+(?:\.\d+)?(?:\s*[kKmMbB])?\b/g) || []).map((s) =>
    s.toLowerCase().replace(/\s+/g, "")
  );
  for (const curr of candCurrencies) {
    if (!origCurrencies.has(curr)) {
      riskFlags.push("fabricated-metric");
      reasons.push(`Added dollar amount not in original bullet: "${curr}"`);
      break;
    }
  }

  // Build normalized skill set from resume profile
  const knownSkills = new Set(
    resumeSkills
      .map((s) => normalizeTerm(s))
      .filter(Boolean)
  );

  // Also include terms in original bullet as known (keep slash tokens like ci/cd intact and split ':')
  const origTokens = new Set(
    originalClean
      .split(/[\s,;.():\[\]]+/)
      .map((t) => normalizeTerm(t))
      .filter(Boolean)
  );

  // 3. Check for new technical terms / unsupported skills
  const candTokens = candidateClean
    .split(/[\s,;.():\[\]]+/)
    .map((t) => normalizeTerm(t))
    .filter(Boolean);

  for (const token of candTokens) {
    if (KNOWN_TECH_LEXICON.has(token)) {
      if (!origTokens.has(token) && !knownSkills.has(token)) {
        riskFlags.push("unsupported-skill");
        reasons.push(
          `Introduced technical term "${token}" not present in original bullet or candidate skills`
        );
        break;
      }
    }
  }

  // 4. Check for newly introduced proper nouns (excluding sentence start)
  const origWords = new Set(originalClean.split(/\s+/).map((w) => w.replace(/[^a-zA-Z]/g, "")));
  const candWords = candidateClean.split(/\s+/);

  for (let i = 1; i < candWords.length; i++) {
    const tokenClean = candWords[i]
      .replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9+/_-]+$/g, "");
    const rawWord = candWords[i].replace(/[^a-zA-Z]/g, "");
    if (!rawWord || rawWord.length < 2) continue;

    // Check if capitalized
    if (/^[A-Z][a-z]+$/.test(rawWord)) {
      const lowerToken = tokenClean.toLowerCase();
      const lower = rawWord.toLowerCase();
      if (
        !COMMON_STOP_WORDS.has(lower) &&
        !COMMON_STOP_WORDS.has(lowerToken) &&
        !KNOWN_TECH_LEXICON.has(lower) &&
        !KNOWN_TECH_LEXICON.has(lowerToken)
      ) {
        // If not in original and not in skills
        if (
          !origWords.has(rawWord) &&
          !origWords.has(lower) &&
          !knownSkills.has(lower) &&
          !knownSkills.has(lowerToken)
        ) {
          // Check if previous word was end of a sentence
          const prev = candWords[i - 1];
          if (!prev.endsWith(".") && !prev.endsWith("!") && !prev.endsWith("?")) {
            // New proper noun detected
            riskFlags.push("fabricated-proper-noun");
            reasons.push(`Introduced new unverified proper noun "${tokenClean || rawWord}"`);
            break;
          }
        }
      }
    }
  }

  const uniqueFlags = Array.from(new Set(riskFlags));
  const collabMatches = candidateClean.match(/\b(peers?|teammates?|colleagues?|collaborat(?:e|ed|ing|ion))\b/gi) || [];
  for (const term of collabMatches) {
    const stem = term.toLowerCase().startsWith("collaborat") ? "collaborat" : term.toLowerCase().replace(/s$/, "");
    if (!new RegExp(`\\b${stem}`, "i").test(originalClean)) {
      uniqueFlags.push("unverified-collaboration");
      reasons.push(`Introduced collaboration claim "${term}" not present in original bullet`);
      break;
    }
  }

  return {
    valid: reasons.length === 0,
    riskFlag: Array.from(new Set(uniqueFlags)).join(", "),
    reasons,
  };
}
