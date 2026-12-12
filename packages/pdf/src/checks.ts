import type { SummaryClaimWarning } from "./types.js";

function cleanCheckText(value: unknown): string {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFD]/g, "")
    .trim();
}

export function buildExportFilename(
  fullName: string | undefined,
  role: string | undefined,
  docType: "tailored" | "comparison" = "tailored"
): string {
  const cleanToken = (val: string, fallback: string) => {
    const cleaned = cleanCheckText(val)
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_|_$/g, "");
    return cleaned || fallback;
  };
  const safeName = cleanToken(fullName || "", "Candidate");
  const safeRole = cleanToken(role || "", "Resume");
  return docType === "comparison"
    ? `${safeName}_${safeRole}_Comparison.pdf`
    : `${safeName}_${safeRole}.pdf`;
}

const SUMMARY_CLAIM_CATALOG: Array<{ term: string; pattern: RegExp; synonyms: string[] }> = [
  { term: "regression", pattern: /\bregression\b/i, synonyms: ["regression", "linear regression", "logistic regression", "regressor"] },
  { term: "classification", pattern: /\bclassification\b/i, synonyms: ["classification", "classifier", "classify", "naive bayes", "roc-auc"] },
  { term: "clustering", pattern: /\bclustering\b/i, synonyms: ["clustering", "clusters", "cluster", "k-means", "dbscan", "unsupervised"] },
  { term: "time series modeling", pattern: /\btime[- ]series(?:\s+modeling|\s+forecasting)?\b/i, synonyms: ["time series", "time-series", "arima", "prophet", "forecasting", "lstm"] },
  { term: "deep learning", pattern: /\bdeep learning\b/i, synonyms: ["deep learning", "cnn", "rnn", "transformer", "transformers", "pytorch", "tensorflow", "neural"] },
  { term: "NLP", pattern: /\b(?:nlp|natural language processing)\b/i, synonyms: ["nlp", "natural language", "bert", "spacy", "llm", "transformers"] },
  { term: "computer vision", pattern: /\bcomputer vision\b/i, synonyms: ["computer vision", "opencv", "yolo", "cnn", "image segmentation"] },
  { term: "Python", pattern: /\bpython\b/i, synonyms: ["python"] },
  { term: "SQL", pattern: /\bsql\b/i, synonyms: ["sql", "postgresql", "mysql", "sqlite"] },
  { term: "TypeScript", pattern: /\btypescript\b/i, synonyms: ["typescript"] },
  { term: "FastAPI", pattern: /\bfastapi\b/i, synonyms: ["fastapi"] },
  { term: "Next.js", pattern: /\bnext\.?js\b/i, synonyms: ["next.js", "nextjs"] },
  { term: "PostgreSQL", pattern: /\bpostgre(?:s|sql)\b/i, synonyms: ["postgresql", "postgres"] },
  { term: "PyTorch", pattern: /\bpytorch\b/i, synonyms: ["pytorch"] },
  { term: "TensorFlow", pattern: /\btensorflow\b/i, synonyms: ["tensorflow"] },
  { term: "Docker", pattern: /\bdocker\b/i, synonyms: ["docker"] },
  { term: "Kubernetes", pattern: /\bkubernetes\b/i, synonyms: ["kubernetes", "k8s"] },
  { term: "NumPy", pattern: /\bnumpy\b/i, synonyms: ["numpy"] },
  { term: "Pandas", pattern: /\bpandas\b/i, synonyms: ["pandas"] },
  { term: "Scikit-learn", pattern: /\bscikit-?learn\b/i, synonyms: ["scikit-learn", "sklearn"] },
  { term: "Llama 3.3", pattern: /\bllama\s*3\.?3?\b/i, synonyms: ["llama 3.3", "llama", "groq"] },
  { term: "AWS", pattern: /\baws\b/i, synonyms: ["aws", "amazon web services"] },
];

/**
 * Checks whether Professional Summary lists any technical skill or method that
 * appears nowhere in Skills or project/experience bullets (Spec Part C #7).
 */
export function findUnverifiedSummaryClaims(params: {
  summary: string;
  skills: string[];
  bullets: string[];
  technologies?: string[];
  educationDetails?: string[];
}): SummaryClaimWarning[] {
  const summary = cleanCheckText(params.summary);
  if (!summary) return [];

  const evidenceCorpus = [
    ...(params.skills || []),
    ...(params.bullets || []),
    ...(params.technologies || []),
    ...(params.educationDetails || []),
  ]
    .join(" \n ")
    .toLowerCase();

  const warnings: SummaryClaimWarning[] = [];
  for (const entry of SUMMARY_CLAIM_CATALOG) {
    if (!entry.pattern.test(summary)) continue;
    const isEvidenced = entry.synonyms.some((syn) => {
      const escaped = syn.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(?:^|[^a-z0-9_])${escaped}(?:$|[^a-z0-9_])`, "i").test(evidenceCorpus);
    });
    if (!isEvidenced) {
      warnings.push({
        term: entry.term,
        reason: `"${entry.term}" is stated in Professional Summary but does not appear in your Skills or bullets.`,
      });
    }
  }
  return warnings;
}
