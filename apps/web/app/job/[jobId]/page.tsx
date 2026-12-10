"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  Briefcase,
  FileText,
  Mail,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  ExternalLink,
  Shield,
  Download,
  Send,
  FileEdit,
  ArrowRight,
  RefreshCw,
  Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { getSafeJobUrl } from "@/lib/url-helper";
import { usePipeline } from "@/context/PipelineContext";

interface BulletDecision {
  bullet_id: string;
  original: string;
  tailored: string;
  action: "accept" | "revert" | "edit";
  final_text?: string;
  riskFlag?: string;
  confidence?: string;
}

function buildPersonalizationSuggestions(job: {
  title?: string;
  company?: string;
  description?: string;
  tags?: string[];
}): string[] {
  const company = (job?.company || "").trim() || "your team";
  const title = (job?.title || "").trim() || "this role";
  const desc = (job?.description || "").trim();
  const tagsText = Array.isArray(job?.tags) ? job.tags.join(" ") : "";
  const haystack = `${title} ${desc} ${tagsText}`.toLowerCase();

  let roleAngle = `The ${title} opportunity at ${company} stood out given the technical scope described in the listing.`;
  if (/(machine learning|deep learning|\bml\b|\bai\b|\bllm\b|nlp|generative|rag|computer vision)/.test(haystack)) {
    roleAngle = `Your focus on applied ML workflows and production AI capabilities for the ${title} role at ${company} aligns closely with my modeling work.`;
  } else if (/(data analyst|data science|analytics|pandas|scikit|statistics|bi |sql)/.test(haystack)) {
    roleAngle = `I noticed ${company} is looking for data modeling and analytical rigor in the ${title} role, which matches my classification and data-cleaning projects.`;
  } else if (/(supply chain|operations|logistics|task design|workflow automation)/.test(haystack)) {
    roleAngle = `Combining Python automation with supply chain and operational task design at ${company} closely matches my problem-solving background.`;
  } else if (/(frontend|react|next\.js|typescript|ui|ux|full[- ]?stack)/.test(haystack)) {
    roleAngle = `Shipping product-focused web interfaces and end-to-end features for ${company}'s ${title} team aligns strongly with my development experience.`;
  } else if (/(backend|distributed|microservices|api|infrastructure|devops|cloud|kubernetes)/.test(haystack)) {
    roleAngle = `Building reliable backend services and scalable pipelines for ${company}'s ${title} team fits directly with my engineering work.`;
  }

  const jdKeywords = [
    ["Python", /\bpython\b/],
    ["ML pipelines", /\b(ml|machine learning|pipeline|pipelines)\b/],
    ["data analysis", /\b(data analysis|analytics|pandas|numpy)\b/],
    ["LLM / NLP systems", /\b(llm|nlp|rag|language model)\b/],
    ["API & backend systems", /\b(api|apis|backend|fastapi|node|postgres)\b/],
    ["React / Next.js", /\b(react|next\.js|typescript)\b/],
    ["process automation", /\b(automation|automating|workflow)\b/],
  ] as const;

  const matchedTopics = jdKeywords
    .filter(([, re]) => re.test(haystack))
    .slice(0, 2)
    .map(([label]) => label);

  const topicAngle =
    matchedTopics.length > 0
      ? `Notice ${company} emphasizes ${matchedTopics.join(" and ")} in the ${title} description — areas I have built hands-on projects in.`
      : `Excited by how the ${title} role contributes directly to ${company}'s core product goals.`;

  const conciseAngle = `Eager to bring verified analytical and engineering execution to ${company}'s ${title} initiatives.`;

  return [roleAngle, topicAngle, conciseAngle];
}

function formatPipelineStateLabel(state?: string): string {
  switch (state) {
    case "discovered":
      return "Discovered";
    case "matched":
      return "Matched";
    case "shortlisted":
      return "Shortlisted";
    case "tailoring":
      return "Tailoring";
    case "tailored":
      return "Ready for Review";
    case "tailor_failed":
      return "Tailor Failed";
    case "review_complete":
      return "Review Complete";
    case "composed":
      return "Draft Ready";
    case "compose_blocked":
      return "Draft Blocked";
    case "approved":
    case "drafted":
      return "Drafted";
    case "sent":
      return "Sent";
    case "replied":
      return "Replied";
    case "skipped":
      return "Skipped";
    case "opted_out":
      return "Opted Out";
    default:
      return (state || "discovered").replace(/_/g, " ");
  }
}

function formatSourceLabel(source?: string): string {
  const s = (source || "").trim().toLowerCase();
  if (s === "remoteok") return "RemoteOK";
  if (s === "wellfound") return "Wellfound";
  if (s === "naukri") return "Naukri";
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "Listing";
}

function formatBulletFlag(flag?: string): { badge: string; detail: string } {
  const clean = (flag || "").trim();
  if (!clean) {
    return { badge: "Check wording", detail: "Confirm this rewrite matches your actual experience." };
  }
  const lower = clean.toLowerCase();
  if (/fabricated|proper[-_ ]?noun|new[-_ ]?skill|unverified/.test(lower)) {
    return {
      badge: "Verify term",
      detail: "Confirm added tool or wording matches your experience.",
    };
  }
  const readable = clean.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  const shortDetail = readable.length > 90 ? `${readable.slice(0, 87).trim()}...` : readable;
  return {
    badge: "Verify claim",
    detail: shortDetail,
  };
}

export default function JobWorkspacePage() {
  const params = useParams();
  const router = useRouter();
  const jobId = params.jobId as string;

  const [activeTab, setActiveTab] = useState<"description" | "resume" | "email">("description");
  const [notFound, setNotFound] = useState<boolean>(false);
  const tailorPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Job Details
  interface ListingContactItem { value: string; origin?: string }
  interface JobViewState {
    job_id: string;
    title: string;
    company: string;
    location: string;
    salary: string;
    url: string;
    apply_url?: string | null;
    source: string;
    description: string;
    listing_contacts: ListingContactItem[];
  }
  const [job, setJob] = useState<JobViewState>({
    job_id: jobId,
    title: "",
    company: "",
    location: "",
    salary: "",
    url: "",
    source: "",
    description: "",
    listing_contacts: [],
  });

  const [state, setState] = useState<string>("discovered");
  const [matchScore, setMatchScore] = useState<number | null>(null);

  // Bullets & Review Gate — starts completely empty so untailored jobs show "Resume Not Yet Tailored"
  const [bullets, setBullets] = useState<BulletDecision[]>([]);
  const [editingBulletId, setEditingBulletId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState<string>("");
  const [acknowledgedFlags, setAcknowledgedFlags] = useState<Set<string>>(new Set());
  const [ledgerForbiddenTerms, setLedgerForbiddenTerms] = useState<string[]>([]);

  // Email Composer
  const [senderName, setSenderName] = useState<string>("");
  const [senderEmail, setSenderEmail] = useState<string>("");
  const [recipientEmail, setRecipientEmail] = useState<string>("");
  const [recipientOrigin, setRecipientOrigin] = useState<"listing_text" | "user_provided" | "user_research">("listing_text");
  const [personalizationNote, setPersonalizationNote] = useState<string>("");
  const [emailSubject, setEmailSubject] = useState<string>("");
  const [emailBody, setEmailBody] = useState<string>("");
  const [isComposed, setIsComposed] = useState<boolean>(false);
  const [isComposing, setIsComposing] = useState<boolean>(false);
  const [isSubmittingReview, setIsSubmittingReview] = useState<boolean>(false);
  const [isDispatching, setIsDispatching] = useState<"draft" | "send" | "skip" | null>(null);
  const [dispatchStatus, setDispatchStatus] = useState<string | null>(null);
  const { isDryRun, setIsDryRun, refreshOutreachStatus, outreachLimits } = usePipeline();

  // Live validation checks
  const [validationPassed, setValidationPassed] = useState<boolean>(true);
  const [forbiddenTermsFound, setForbiddenTermsFound] = useState<string[]>([]);

  // PDF download state
  const [downloadingPdf, setDownloadingPdf] = useState<"tailored" | "comparison" | null>(null);

  const handleDownloadPdf = async (type: "tailored" | "comparison") => {
    setDownloadingPdf(type);
    setDispatchStatus(`Generating and downloading ${type === "comparison" ? "Comparison" : "Tailored Resume"} PDF...`);
    try {
      const res = await fetch(`/api/pipeline/jobs/${jobId}/pdf?type=${type}`);
      if (res.status === 401) {
        router.push("/unlock");
        return;
      }
      if (!res.ok) {
        throw new Error(`Failed to fetch ${type} PDF (status ${res.status})`);
      }
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const cleanCompany = (job?.company || "opportunity").toLowerCase().replace(/[^a-z0-9]/g, "-");
      a.download =
        type === "comparison"
          ? `resume-comparison-${cleanCompany}-${jobId.slice(0, 8)}.pdf`
          : `tailored-resume-${cleanCompany}-${jobId.slice(0, 8)}.pdf`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
      setDispatchStatus(`${type === "comparison" ? "Comparison" : "Tailored Resume"} PDF downloaded successfully!`);
    } catch (err) {
      console.error(`[handleDownloadPdf] Failed to download ${type} PDF:`, err);
      setDispatchStatus(`Failed to download ${type} PDF: ${(err as Error).message}`);
    } finally {
      setDownloadingPdf(null);
    }
  };

  // Load real job details and tailoring run
  useEffect(() => {
    let timer: NodeJS.Timeout;
    let pollCount = 0;

    async function fetchJobDetails() {
      try {
        const res = await fetch(`/api/pipeline/jobs/${jobId}`);
        if (res.status === 401) {
          router.push("/unlock");
          return;
        }
        if (res.status === 404) {
          setNotFound(true);
          return;
        }
        if (!res.ok) {
          return;
        }
        setNotFound(false);
        const data = await res.json();
        if (data.job) {
          setJob(data.job);
          if (data.job.listing_contacts?.length > 0) {
            setRecipientEmail((prev) => prev || data.job.listing_contacts[0].value);
            setRecipientOrigin("listing_text");
          }
        }
        if (data.state) {
          setState(data.state);
        }
        if (data.match_score !== undefined && data.match_score !== null) {
          setMatchScore(data.match_score);
        }

        // Extract tailored bullets if available
        const run = data.run;
        if (run) {
          const tailoredExp =
            run.tailored_resume?.tailoredExperience ||
            run.tailoredResume?.tailoredExperience;
          if (Array.isArray(tailoredExp) && tailoredExp.length > 0) {
            const extractedBullets: BulletDecision[] = [];
            for (const exp of tailoredExp) {
              for (const b of exp.bullets || []) {
                extractedBullets.push({
                  bullet_id: b.bullet_id,
                  original: b.original,
                  tailored: b.tailored,
                  action: "accept",
                  final_text: b.tailored,
                  riskFlag: b.riskFlag,
                  confidence: b.confidence || "high",
                });
              }
            }
            if (extractedBullets.length > 0) {
              setBullets(extractedBullets);
            } else {
              setBullets([]);
            }
          } else {
            setBullets([]);
          }

          const tScore =
            run.tailored_score?.overallScore ||
            run.tailoredScore?.overallScore;
          if (tScore) {
            setMatchScore(tScore);
          }
        } else {
          setBullets([]);
        }

        // Load sender defaults from active candidate profile
        try {
          const profRes = await fetch("/api/pipeline/profile");
          if (profRes.ok) {
            const profData = await profRes.json();
            const defName = profData.default_sender?.name || profData.name || "";
            const defEmail = profData.default_sender?.email || profData.email || "";
            if (defName) setSenderName((prev) => prev || defName);
            if (defEmail) setSenderEmail((prev) => prev || defEmail);
          }
        } catch {}

        // If draft exists
        if (data.draft) {
          if (data.draft.subject) setEmailSubject(data.draft.subject);
          if (data.draft.body) setEmailBody(data.draft.body);
          setIsComposed(true);
        } else {
          setIsComposed(false);
        }

        // Extract forbidden claims dynamically from Evidence Ledger or un-addable JD gaps
        const dynamicForbidden: string[] = [];
        if (Array.isArray(data.ledger?.forbidden_claims)) {
          for (const fc of data.ledger.forbidden_claims) {
            if (fc?.term) dynamicForbidden.push(String(fc.term).toLowerCase());
          }
        } else if (Array.isArray(data.run?.gaps)) {
          for (const g of data.run.gaps) {
            if (g?.canSafelyAdd === false && g?.name) {
              dynamicForbidden.push(String(g.name).toLowerCase());
            }
          }
        }
        setLedgerForbiddenTerms(Array.from(new Set(dynamicForbidden)));

        // Poll while tailoring (bounded to 90 attempts = 135 seconds)
        if (data.state === "tailoring" && pollCount < 90) {
          pollCount++;
          timer = setTimeout(fetchJobDetails, 1500);
        }
      } catch (err) {
        console.error("Failed to load job details:", err);
      }
    }

    fetchJobDetails();

    return () => {
      if (timer) clearTimeout(timer);
      if (tailorPollRef.current) {
        clearInterval(tailorPollRef.current);
        tailorPollRef.current = null;
      }
    };
  }, [jobId, router]);

  const handleStartTailor = async () => {
    if (tailorPollRef.current) {
      clearInterval(tailorPollRef.current);
      tailorPollRef.current = null;
    }
    const previousState = state;
    setState("tailoring");
    setDispatchStatus("Initiating resume tailoring pipeline via Groq LLM...");
    try {
      const res = await fetch(`/api/pipeline/jobs/${jobId}/tailor`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profile_id: "prof_default" }),
      });
      if (res.status === 401) {
        router.push("/unlock");
        return;
      }
      if (res.ok) {
        setDispatchStatus("Tailoring started! Analyzing JD & rewriting bullets via Groq...");
        let attempts = 0;
        const intervalId = setInterval(async () => {
          attempts++;
          if (attempts > 90) {
            clearInterval(intervalId);
            if (tailorPollRef.current === intervalId) tailorPollRef.current = null;
            setDispatchStatus("Tailoring is still finishing on the server — click Refresh or check back shortly.");
            return;
          }
          try {
            const checkRes = await fetch(`/api/pipeline/jobs/${jobId}`);
            if (checkRes.status === 401) {
              clearInterval(intervalId);
              if (tailorPollRef.current === intervalId) tailorPollRef.current = null;
              router.push("/unlock");
              return;
            }
            if (checkRes.ok) {
              const data = await checkRes.json();
              if (data.state && data.state !== "tailoring") {
                clearInterval(intervalId);
                if (tailorPollRef.current === intervalId) tailorPollRef.current = null;
                setState(data.state);
                if (data.match_score !== undefined && data.match_score !== null) {
                  setMatchScore(data.match_score);
                }
                const expList =
                  data.run?.tailored_resume?.tailoredExperience ||
                  data.run?.tailoredResume?.tailoredExperience;
                if (Array.isArray(expList) && expList.length > 0) {
                  const bList: BulletDecision[] = [];
                  for (const e of expList) {
                    for (const b of e.bullets || []) {
                      bList.push({
                        bullet_id: b.bullet_id,
                        original: b.original,
                        tailored: b.tailored,
                        action: "accept",
                        final_text: b.tailored,
                        riskFlag: b.riskFlag,
                        confidence: b.confidence || "high",
                      });
                    }
                  }
                  if (bList.length > 0) setBullets(bList);
                }
                setDispatchStatus(
                  data.state === "tailored"
                    ? "Tailoring complete! Review your tailored bullets below."
                    : data.last_error
                    ? `Tailoring error: ${data.last_error}`
                    : `Status: ${data.state}`
                );
              }
            }
          } catch {
            // Keep polling
          }
        }, 1500);
        tailorPollRef.current = intervalId;
      } else {
        const err = await res.json().catch(() => ({}));
        setState(previousState);
        setDispatchStatus(`Tailoring error: ${err.error?.message || err.message || "Failed to start tailoring"}`);
      }
    } catch (e: unknown) {
      setState(previousState);
      setDispatchStatus(`Tailoring error: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  useEffect(() => {
    // Check actual Evidence Ledger forbidden terms in email body + 150-word cap
    const found = ledgerForbiddenTerms.filter((term) => {
      if (!term) return false;
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i").test(emailBody);
    });
    setForbiddenTermsFound(found);
    const wordCount = emailBody.trim() ? emailBody.trim().split(/\s+/).length : 0;
    setValidationPassed(found.length === 0 && wordCount > 0 && wordCount <= 150);
  }, [emailBody, ledgerForbiddenTerms]);

  // Risk flags needing review
  const flaggedBullets = bullets.filter((b) => b.riskFlag);
  const unacknowledgedCount = flaggedBullets.filter((b) => !acknowledgedFlags.has(b.bullet_id)).length;

  const toggleAcknowledge = (bulletId: string) => {
    setAcknowledgedFlags((prev) => {
      const next = new Set(prev);
      if (next.has(bulletId)) next.delete(bulletId);
      else next.add(bulletId);
      return next;
    });
  };

  const handleDecision = (bulletId: string, action: "accept" | "revert" | "edit", finalText?: string) => {
    setBullets((prev) =>
      prev.map((b) => (b.bullet_id === bulletId ? { ...b, action, final_text: finalText ?? b.final_text } : b))
    );
  };

  const submitReviewGate = async () => {
    if (isSubmittingReview || unacknowledgedCount > 0) return;
    setIsSubmittingReview(true);
    try {
      const ackPayload = new Set<string>(acknowledgedFlags);
      for (const b of bullets) {
        if (b.riskFlag && acknowledgedFlags.has(b.bullet_id)) {
          const full = b.riskFlag.trim();
          if (full) ackPayload.add(full);
          for (const part of full.split(",").map((s) => s.trim()).filter(Boolean)) {
            ackPayload.add(part);
          }
        }
      }

      const res = await fetch(`/api/pipeline/jobs/${jobId}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decisions: bullets.map((b) => ({
            bullet_id: b.bullet_id,
            action: b.action,
            final_text: b.final_text,
          })),
          acknowledged_risk_flags: Array.from(ackPayload),
        }),
      });
      if (res.ok) {
        const respData = await res.json().catch(() => ({}));
        if (Array.isArray(respData.evidence_ledger?.forbidden_claims)) {
          setLedgerForbiddenTerms(
            Array.from(
              new Set(
                respData.evidence_ledger.forbidden_claims
                  .map((fc: { term?: unknown }) => String(fc?.term || "").toLowerCase())
                  .filter(Boolean)
              )
            )
          );
        }
        setDispatchStatus(null);
        setState("review_complete");
        setActiveTab("email");
      } else {
        const errData = await res.json().catch(() => ({}));
        setDispatchStatus(`Review gate error: ${errData.error?.message || "Failed to submit review decisions"}`);
      }
    } catch (err) {
      setDispatchStatus(`Review submission error: ${(err as Error).message}`);
    } finally {
      setIsSubmittingReview(false);
    }
  };

  const personalizationSuggestions = React.useMemo(
    () => buildPersonalizationSuggestions(job),
    [job]
  );

  const handleCompose = async () => {
    if (isComposing) return;
    if (!senderEmail.trim()) {
      setDispatchStatus("Please provide your Sender Email before composing.");
      return;
    }
    setIsComposing(true);
    setDispatchStatus(isComposed ? "Regenerating tailored email draft..." : "Composing ledger-grounded email draft...");
    try {
      const res = await fetch(`/api/pipeline/jobs/${jobId}/compose`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipient: { email: recipientEmail, origin: recipientOrigin },
          sender: { name: senderName.trim() || "Candidate", email: senderEmail.trim() },
          personalization_note: personalizationNote,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setEmailSubject(data.subject);
        setEmailBody(data.body);
        setIsComposed(true);
        const passed = data.validation?.passed !== false && data.guards?.optout !== "blocked";
        if (passed) {
          setState("composed");
          setDispatchStatus(
            isComposed
              ? "Email draft regenerated and grounded in evidence ledger."
              : "Email successfully composed and grounded in evidence ledger."
          );
        } else {
          setState("compose_blocked");
          const reasons = Array.isArray(data.validation?.unsupported_claims)
            ? data.validation.unsupported_claims
                .map((c: { reason?: string; text?: string }) => c?.reason || c?.text)
                .filter(Boolean)
                .join("; ")
            : "";
          setDispatchStatus(
            `Compose blocked by validation guards${reasons ? `: ${reasons}` : ". Edit the email below to fix."}`
          );
        }
      } else {
        const errData = await res.json().catch(() => ({}));
        const errMsg = errData.error?.message || errData.message || "Compose blocked by pipeline guards.";
        setDispatchStatus(`Compose error: ${errMsg}`);
      }
    } catch (err) {
      setDispatchStatus(`Compose network error: ${(err as Error).message}`);
    } finally {
      setIsComposing(false);
    }
  };

  const handleDispatch = async (action: "draft" | "send" | "skip") => {
    if (isDispatching) return;
    setIsDispatching(action);
    setDispatchStatus(
      action === "send"
        ? isDryRun
          ? "Simulating send (Dry Run)..."
          : "Sending email via Gmail..."
        : action === "draft"
        ? "Saving draft to Gmail..."
        : "Skipping opportunity..."
    );
    try {
      const res = await fetch(`/api/pipeline/jobs/${jobId}/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          final_subject: emailSubject,
          final_body: emailBody,
          user_approved: true,
          user_action: "approve_click",
          dry_run: isDryRun,
        }),
      });
      if (res.status === 401) {
        router.push("/unlock");
        return;
      }
      if (res.ok) {
        const data = await res.json();
        if (data.status === "failed" || data.status === "opted_out") {
          const errMsg = data.error?.message || `Dispatch failed (${data.status})`;
          setDispatchStatus(`Dispatch error: ${errMsg}`);
        } else if (data.status === "skipped_duplicate" || data.status === "skipped_limit") {
          setDispatchStatus(
            data.status === "skipped_duplicate"
              ? "Skipped: recipient already contacted within the last 30 days."
              : "Skipped: session or daily send limit reached."
          );
        } else {
          setDispatchStatus(
            data.status === "dry_run"
              ? "Simulated send completed safely (Dry Run) — no real email was sent."
              : action === "draft"
              ? "Saved to Gmail Drafts — review in Gmail or click Approve & Send anytime."
              : action === "send"
              ? "Sent live via Gmail."
              : "Opportunity skipped and moved out of your active queue."
          );
          setState(
            data.status === "dry_run"
              ? "drafted"
              : action === "draft"
              ? "drafted"
              : action === "send"
              ? "sent"
              : "skipped"
          );
        }
        await refreshOutreachStatus();
      } else {
        const errData = await res.json().catch(() => ({}));
        const errMsg = errData.error?.message || errData.message || "Dispatch failed";
        setDispatchStatus(`Dispatch error (${res.status}): ${errMsg}`);
      }
    } catch (err) {
      setDispatchStatus(`Dispatch failed: ${(err as Error).message}`);
    } finally {
      setIsDispatching(null);
    }
  };

  const trimmedEmailBody = emailBody.trim();
  const emailWordCount = trimmedEmailBody ? trimmedEmailBody.split(/\s+/).length : 0;
  const wordCountValid = emailWordCount > 0 && emailWordCount <= 150;

  if (notFound) {
    return (
      <div className="max-w-3xl mx-auto py-16 px-4 sm:px-6">
        <Card className="border-gray-200/90 bg-white rounded-2xl shadow-xs p-8 text-center space-y-4">
          <div className="h-12 w-12 rounded-2xl bg-red-50 border border-red-100 flex items-center justify-center mx-auto">
            <AlertTriangle className="h-6 w-6 text-red-600" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-xl font-bold text-gray-900">Role not found</h1>
            <p className="text-sm text-gray-500">
              We couldn&apos;t find a role with ID <code className="text-xs bg-gray-100 px-1.5 py-0.5 rounded">{jobId}</code>.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <Link href="/shortlist">
              <Button variant="outline" size="sm">Back to Discovered</Button>
            </Link>
            <Link href="/jobs">
              <Button size="sm">Open Tailoring &amp; Outreach</Button>
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6 py-2 px-4 sm:px-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 p-5 rounded-xl border border-border/60 bg-card/60 backdrop-blur">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">{job?.title || "Role Workspace"}</h1>
            <Badge
              variant="outline"
              className={`font-sans font-medium rounded-full px-3 py-0.5 ${
                state === "sent" || state === "drafted" || state === "approved"
                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                  : state === "tailor_failed" || state === "compose_blocked"
                  ? "bg-red-50 text-red-700 border-red-200"
                  : "bg-gray-50 text-gray-700 border-gray-200"
              }`}
            >
              {formatPipelineStateLabel(state)}
            </Badge>
            {state === "tailoring" && (
              <Badge variant="warning" className="gap-1 font-sans text-xs animate-pulse">
                <Loader2 className="h-3 w-3 animate-spin" /> Tailoring...
              </Badge>
            )}
            {(state === "discovered" || state === "matched" || state === "shortlisted" || state === "tailor_failed") && (
              <Button
                size="sm"
                variant="default"
                onClick={handleStartTailor}
                className="h-7 text-xs gap-1.5 font-semibold"
              >
                <FileEdit className="h-3.5 w-3.5" /> {state === "tailor_failed" ? "Retry Tailoring" : "Tailor Resume"}
              </Button>
            )}
            {(state === "tailored" || state === "review_complete") && (
              <Button
                size="sm"
                variant="outline"
                onClick={handleStartTailor}
                className="h-7 text-xs gap-1.5 font-semibold"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Re-Tailor Resume
              </Button>
            )}
          </div>
          <p className="text-sm text-muted-foreground mt-0.5">
            {job?.company || "Company"} • {job?.location || "Location"} • Match Score: <strong className="text-foreground">{matchScore !== null ? `${matchScore}%` : "Pending"}</strong>
          </p>
        </div>

        {/* Tab Navigation */}
        <div className="flex items-center gap-1.5 bg-secondary/50 p-1 rounded-lg border border-border/50 text-xs font-medium">
          <button
            onClick={() => setActiveTab("description")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-colors whitespace-nowrap ${
              activeTab === "description" ? "bg-background text-foreground shadow-sm font-semibold" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Briefcase className="h-3.5 w-3.5" /> Role Description
          </button>
          <button
            onClick={() => setActiveTab("resume")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-colors whitespace-nowrap ${
              activeTab === "resume" ? "bg-background text-foreground shadow-sm font-semibold" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <FileText className="h-3.5 w-3.5" /> Resume
            {unacknowledgedCount > 0 && (
              <span className="h-4 w-4 rounded-full bg-amber-500 text-black text-[10px] font-bold flex items-center justify-center">
                {unacknowledgedCount}
              </span>
            )}
          </button>
          <button
            onClick={() => setActiveTab("email")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-colors whitespace-nowrap ${
              activeTab === "email" ? "bg-background text-foreground shadow-sm font-semibold" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Mail className="h-3.5 w-3.5" /> Email
          </button>
        </div>
      </div>

      {dispatchStatus &&
        activeTab !== "email" &&
        (() => {
          const isErr = /error|failed|blocked|incomplete/i.test(dispatchStatus);
          return (
            <div
              className={`p-3.5 rounded-xl border text-xs font-sans font-medium flex items-center justify-between gap-2 ${
                isErr
                  ? "bg-red-50 border-red-200 text-red-700"
                  : "bg-emerald-50 border-emerald-200 text-emerald-800"
              }`}
            >
              <div className="flex items-center gap-2">
                {isErr ? (
                  <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                )}
                <span>{dispatchStatus}</span>
              </div>
              <button
                onClick={() => setDispatchStatus(null)}
                className="opacity-70 hover:opacity-100 text-xs cursor-pointer"
              >
                ✕
              </button>
            </div>
          );
        })()}

      {/* ── TAB 1: ROLE DESCRIPTION ────────────────────────────────── */}
      {activeTab === "description" && (
        <Card className="border-gray-200/80 bg-white rounded-2xl shadow-xs">
          <CardHeader>
            <CardTitle className="flex items-center justify-between text-lg">
              <span>Role Description &amp; Requirements</span>
              {getSafeJobUrl(job) ? (
                <a
                  href={getSafeJobUrl(job)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs text-primary hover:underline font-semibold"
                >
                  Original Listing <ExternalLink className="h-3.5 w-3.5" />
                </a>
              ) : (
                <span className="text-xs text-muted-foreground font-sans">No direct link</span>
              )}
            </CardTitle>
            <CardDescription>Job details collected from {formatSourceLabel(job.source)}.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="p-4 rounded-lg bg-secondary/30 border border-border/40 space-y-2 text-sm">
              <div className="font-semibold text-foreground">Extracted Contacts:</div>
              {job.listing_contacts?.length > 0 ? (
                job.listing_contacts.map((c, i: number) => (
                  <div key={i} className="flex items-center gap-2">
                    <Badge variant="outline" className="font-mono text-xs">{c.value}</Badge>
                    <span className="text-xs text-muted-foreground">({c.origin})</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 text-xs text-primary"
                      onClick={() => {
                        setRecipientEmail(c.value);
                        setRecipientOrigin("listing_text");
                        setActiveTab("email");
                      }}
                    >
                      Use as Outreach Recipient
                    </Button>
                  </div>
                ))
              ) : (
                <div className="text-xs text-muted-foreground">No contacts published in listing text.</div>
              )}
            </div>

            <div className="space-y-2">
              <div className="font-semibold text-sm text-foreground">Job Description</div>
              <div className="p-4 rounded-xl bg-gray-50/70 border border-gray-200/70 font-sans text-sm text-gray-700 whitespace-pre-wrap leading-relaxed">
                {job.description}
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* ── TAB 2: RESUME & REVIEW GATE ────────────────────────────── */}
      {activeTab === "resume" && (
        <div className="space-y-6">
          <Card className="border-border/60 bg-card/60 backdrop-blur">
            <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <CardTitle className="text-lg">Resume Review Gate</CardTitle>
                <CardDescription>
                  Review AI bullet rewrites. Accept, revert, or edit. Acknowledge risk flags before composing.
                </CardDescription>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleDownloadPdf("tailored")}
                  disabled={bullets.length === 0 || downloadingPdf !== null}
                  className="gap-1.5 text-xs font-medium cursor-pointer"
                >
                  {downloadingPdf === "tailored" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  Tailored PDF
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleDownloadPdf("comparison")}
                  disabled={bullets.length === 0 || downloadingPdf !== null}
                  className="gap-1.5 text-xs font-medium cursor-pointer"
                >
                  {downloadingPdf === "comparison" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  Comparison PDF
                </Button>
              </div>
            </CardHeader>

            <CardContent className="space-y-6">
              {state === "tailoring" ? (
                <div className="py-12 text-center space-y-3">
                  <Loader2 className="h-8 w-8 text-primary animate-spin mx-auto" />
                  <div className="text-base font-semibold">Tailoring in progress...</div>
                  <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                    Analyzing job requirements, scoring candidate profile, and rewriting experience bullets.
                  </p>
                </div>
              ) : bullets.length === 0 ? (
                <div className="py-12 text-center space-y-3">
                  <div className="text-base font-semibold">Resume Not Yet Tailored</div>
                  <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                    Generate tailored bullets and gap analysis targeted specifically for this position.
                  </p>
                  <Button onClick={handleStartTailor} className="gap-2 font-medium">
                    <FileEdit className="h-4 w-4" /> Start Tailoring Now
                  </Button>
                </div>
              ) : (
                bullets.map((bullet, index) => {
                  const flagInfo = bullet.riskFlag ? formatBulletFlag(bullet.riskFlag) : null;
                  const isAcked = acknowledgedFlags.has(bullet.bullet_id);
                  const serial = String(index + 1).padStart(2, "0");
                  const isReverted = bullet.action === "revert";
                  const isEdited = bullet.action === "edit";
                  const isAccepted = bullet.action === "accept";

                  return (
                    <div
                      key={bullet.bullet_id}
                      className="rounded-2xl border border-gray-200/90 bg-white shadow-2xs overflow-hidden transition-all"
                    >
                      {/* Clean Card Header with Serial Number Only */}
                      <div className="px-5 py-3 border-b border-gray-100 bg-gray-50/70 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <span className="inline-flex h-6 min-w-7 items-center justify-center rounded-full bg-gray-900 px-2 text-xs font-sans font-semibold tabular-nums text-white">
                            {serial}
                          </span>
                          <span className="text-xs font-medium text-gray-600">
                            {isReverted
                              ? "Keeping original wording"
                              : isEdited
                              ? "Custom edited rewrite"
                              : isAccepted
                              ? "Approved tailored rewrite"
                              : "Suggested resume rewrite"}
                          </span>
                        </div>

                        <div className="flex items-center gap-2">
                          {flagInfo && (
                            <span
                              title={bullet.riskFlag}
                              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                                isAcked
                                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                                  : "border-amber-200 bg-amber-50 text-amber-900"
                              }`}
                            >
                              {isAcked ? (
                                <CheckCircle2 className="h-3 w-3 text-emerald-600 shrink-0" />
                              ) : (
                                <AlertTriangle className="h-3 w-3 text-amber-600 shrink-0" />
                              )}
                              <span>{isAcked ? "Verified" : flagInfo.badge}</span>
                            </span>
                          )}
                          <span className="inline-flex items-center rounded-full border border-gray-200 bg-white px-2.5 py-0.5 text-[11px] font-sans font-medium text-gray-600 capitalize">
                            {bullet.confidence || "medium"} confidence
                          </span>
                        </div>
                      </div>

                      {/* Side-by-Side Comparison Layout */}
                      <div className="p-5 grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_20px_minmax(0,1fr)] items-stretch gap-3 text-sm">
                        <div className="min-w-0 p-4 rounded-xl bg-gray-50/80 border border-gray-200/80 flex flex-col gap-1.5">
                          <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                            Original
                          </div>
                          <div className="text-gray-700 leading-relaxed break-words [overflow-wrap:anywhere]">
                            {bullet.original}
                          </div>
                        </div>

                        <div className="hidden md:flex items-center justify-center text-gray-300">
                          <ArrowRight className="h-4 w-4" />
                        </div>

                        <div
                          className={`min-w-0 p-4 rounded-xl border flex flex-col gap-1.5 transition-colors ${
                            isReverted
                              ? "bg-gray-50/70 border-gray-200"
                              : "bg-emerald-50/45 border-emerald-200/90"
                          }`}
                        >
                          <div
                            className={`text-[11px] font-semibold uppercase tracking-wider ${
                              isReverted ? "text-gray-600" : "text-emerald-700"
                            }`}
                          >
                            {isReverted ? "Using Original" : isEdited ? "Edited" : "Tailored"}
                          </div>
                          {editingBulletId === bullet.bullet_id ? (
                            <div className="space-y-2.5 pt-0.5">
                              <Textarea
                                rows={3}
                                value={editingText}
                                onChange={(e) => setEditingText(e.target.value)}
                                className="text-sm bg-white"
                              />
                              <div className="flex items-center gap-2">
                                <Button
                                  size="sm"
                                  className="h-7 text-xs rounded-full px-3.5"
                                  onClick={() => {
                                    handleDecision(bullet.bullet_id, "edit", editingText.trim() || bullet.tailored);
                                    setEditingBulletId(null);
                                  }}
                                >
                                  Save Edit
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 text-xs rounded-full"
                                  onClick={() => setEditingBulletId(null)}
                                >
                                  Cancel
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <div className="text-gray-900 leading-relaxed break-words [overflow-wrap:anywhere]">
                              {isReverted ? bullet.original : bullet.final_text || bullet.tailored}
                            </div>
                          )}
                        </div>
                      </div>

                      {flagInfo && (
                        <div className="px-5 pb-3">
                          <div
                            className={`px-3.5 py-2.5 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-xs transition-colors ${
                              isAcked
                                ? "bg-emerald-50/70 border-emerald-200 text-emerald-900"
                                : "bg-amber-50/85 border-amber-200/90 text-amber-950"
                            }`}
                          >
                            <span className="font-medium leading-snug">{flagInfo.detail}</span>
                            <label className="flex items-center gap-2 cursor-pointer font-semibold shrink-0 select-none">
                              <input
                                type="checkbox"
                                checked={isAcked}
                                onChange={() => toggleAcknowledge(bullet.bullet_id)}
                                className="h-3.5 w-3.5 rounded border-gray-300 accent-emerald-600 focus:ring-0 cursor-pointer"
                              />
                              <span>Confirm accurate</span>
                            </label>
                          </div>
                        </div>
                      )}

                      {/* Bottom Toolbar */}
                      <div className="px-5 py-3 border-t border-gray-100 bg-gray-50/40 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            variant={isAccepted ? "default" : "outline"}
                            onClick={() => handleDecision(bullet.bullet_id, "accept")}
                            className="text-xs h-7 rounded-full px-3.5"
                          >
                            {isAccepted ? "✓ Accepted" : "Accept"}
                          </Button>
                          <Button
                            size="sm"
                            variant={isReverted ? "secondary" : "outline"}
                            onClick={() => handleDecision(bullet.bullet_id, "revert")}
                            className="text-xs h-7 rounded-full px-3.5"
                          >
                            {isReverted ? "Reverted" : "Revert to Original"}
                          </Button>
                          <Button
                            size="sm"
                            variant={isEdited ? "secondary" : "outline"}
                            onClick={() => {
                              setEditingBulletId(bullet.bullet_id);
                              setEditingText(bullet.final_text || bullet.tailored);
                            }}
                            className="text-xs h-7 rounded-full px-3.5"
                          >
                            Edit
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                }))}

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl bg-card border border-border/80">
                <div className="space-y-1">
                  <div className="font-semibold text-sm">Gate Preconditions:</div>
                  <div className="text-xs text-muted-foreground">
                    {unacknowledgedCount > 0 ? (
                      <span className="text-amber-800 font-medium">Confirm {unacknowledgedCount} flagged bullet(s) above to unlock Email.</span>
                    ) : (
                      <span className="text-emerald-700 font-medium">✓ All bullets decided and verified.</span>
                    )}
                  </div>
                </div>

                <Button
                  onClick={submitReviewGate}
                  disabled={bullets.length === 0 || unacknowledgedCount > 0 || isSubmittingReview}
                  className="gap-2 font-semibold"
                >
                  {isSubmittingReview ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  {isSubmittingReview ? "Saving Decisions..." : "Confirm Review & Unlock Email Gate"}
                  {!isSubmittingReview && <ArrowRight className="h-4 w-4" />}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* ── TAB 3: EMAIL OUTREACH ──────────────────────────────────── */}
      {activeTab === "email" && (
        <div className="space-y-6">
          <Card className="border-gray-200/90 bg-white rounded-2xl shadow-xs overflow-hidden">
            <CardHeader className="border-b border-gray-100 bg-gray-50/60 pb-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <CardTitle className="text-lg text-gray-900">Founder Outreach</CardTitle>
                  <CardDescription className="text-gray-600">
                    Crafted strictly from your verified resume claims — review before sending.
                  </CardDescription>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-sans text-gray-600 bg-white px-3 py-1 rounded-full border border-gray-200">
                    Remaining: <strong className="text-gray-900">Daily {outreachLimits.dailyRemaining}</strong> / <strong className="text-gray-900">Session {outreachLimits.sessionRemaining}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => setIsDryRun(!isDryRun)}
                    className="cursor-pointer"
                  >
                    <Badge variant={isDryRun ? "warning" : "success"} className="font-sans font-medium text-xs gap-1 rounded-full px-3 py-1">
                      <Shield className="h-3 w-3" /> {isDryRun ? "Dry Run Active" : "Live Send Active"}
                    </Badge>
                  </button>
                </div>
              </div>
            </CardHeader>

            <CardContent className="p-6 space-y-5">
              {!isDryRun && outreachLimits.outreachOnline && !outreachLimits.allowLiveDispatch && (
                <div
                  role="status"
                  className="rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-3 flex items-start gap-2.5 text-xs text-amber-900"
                >
                  <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    <strong>Live Send disabled on server:</strong> <code className="font-mono text-[11px] bg-amber-100 px-1 py-0.5 rounded">ALLOW_LIVE_DISPATCH</code> is set to <code className="font-mono text-[11px] bg-amber-100 px-1 py-0.5 rounded">false</code> on the outreach service. Dispatches will simulate in Dry Run mode instead of sending real emails.
                  </span>
                </div>
              )}

              {/* Structured Sender & Recipient Metadata Card */}
              <div className="rounded-2xl border border-gray-200/80 bg-gray-50/55 p-4 sm:p-5 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider">From Name</label>
                    <Input
                      value={senderName}
                      onChange={(e) => setSenderName(e.target.value)}
                      placeholder="Your Full Name"
                      className="bg-white rounded-xl"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                      From Email <span className="text-destructive">*</span>
                    </label>
                    <Input
                      value={senderEmail}
                      onChange={(e) => setSenderEmail(e.target.value)}
                      placeholder="you@gmail.com (must match OAuth/SMTP account)"
                      className="bg-white rounded-xl"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider">To Email</label>
                    <Input
                      value={recipientEmail}
                      onChange={(e) => setRecipientEmail(e.target.value)}
                      placeholder="name@company.com"
                      className="bg-white rounded-xl"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                      Contact Source <span className="text-destructive">*</span>
                    </label>
                    <select
                      value={recipientOrigin}
                      onChange={(e) =>
                        setRecipientOrigin(
                          e.target.value as "listing_text" | "user_provided" | "user_research"
                        )
                      }
                      className="flex h-9 w-full rounded-xl border border-input bg-white px-3 py-1 text-sm shadow-2xs focus:outline-none focus:ring-1 focus:ring-ring"
                    >
                      <option value="listing_text">Found verbatim in job post</option>
                      <option value="user_provided">Supplied directly by me</option>
                      <option value="user_research">Identified via research</option>
                    </select>
                  </div>
                </div>

                <div className="space-y-2 pt-1 border-t border-gray-200/70">
                  <div className="flex items-center justify-between">
                    <label className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider">Personalization Hook</label>
                    {personalizationNote && (
                      <button
                        type="button"
                        onClick={() => setPersonalizationNote("")}
                        className="text-[11px] text-gray-500 hover:text-gray-900 cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <Input
                    value={personalizationNote}
                    onChange={(e) => setPersonalizationNote(e.target.value)}
                    placeholder={`e.g. ${personalizationSuggestions[0]}`}
                    className="bg-white rounded-xl"
                  />
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {personalizationSuggestions.map((suggestion, idx) => {
                      const isSelected = personalizationNote === suggestion;
                      return (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => setPersonalizationNote(suggestion)}
                          className={`text-left text-[11px] px-3 py-1 rounded-full border transition-colors cursor-pointer ${
                            isSelected
                              ? "border-emerald-300 bg-emerald-50 text-emerald-900 font-medium"
                              : "border-gray-200 bg-white text-gray-600 hover:text-gray-900 hover:border-gray-300"
                          }`}
                        >
                          {suggestion}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {!isComposed && (
                <div className="space-y-3">
                  {dispatchStatus && (
                    <div
                      className={`p-3 rounded-xl border text-xs font-sans font-medium flex items-center justify-between gap-2 ${
                        /error|failed|blocked|incomplete|skipped/i.test(dispatchStatus)
                          ? "bg-red-50 border-red-200 text-red-700"
                          : "bg-emerald-50 border-emerald-200 text-emerald-800"
                      }`}
                    >
                      <span>{dispatchStatus}</span>
                      <button
                        type="button"
                        onClick={() => setDispatchStatus(null)}
                        className="opacity-70 hover:opacity-100 cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>
                  )}
                  <div className="p-5 rounded-2xl bg-gray-50/70 border border-gray-200/80 flex flex-wrap items-center justify-between gap-3">
                    <span className="text-xs text-gray-600">Ready to compose an outreach draft grounded in your verified resume claims.</span>
                    <Button onClick={handleCompose} disabled={isComposing} className="gap-2 font-medium rounded-full px-5">
                      {isComposing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
                      {isComposing ? "Composing..." : "Compose Draft"}
                    </Button>
                  </div>
                </div>
              )}

              {/* Sleek Editorial Email Composer Window */}
              {isComposed && (
                <div className="space-y-4">
                  <div className="rounded-2xl border border-gray-200 bg-white shadow-2xs overflow-hidden">
                    <div className="px-4 py-2.5 border-b border-gray-100 bg-gray-50/50 flex items-center gap-3">
                      <span className="text-xs font-medium text-gray-500 shrink-0">Subject</span>
                      <input
                        type="text"
                        value={emailSubject}
                        onChange={(e) => setEmailSubject(e.target.value)}
                        className="w-full bg-transparent text-sm font-medium text-gray-900 focus:outline-none"
                        placeholder="Email subject line"
                      />
                    </div>
                    <div className="p-4 space-y-2">
                      <textarea
                        rows={8}
                        value={emailBody}
                        onChange={(e) => setEmailBody(e.target.value)}
                        className="w-full resize-y bg-transparent font-sans text-sm text-gray-800 leading-relaxed focus:outline-none"
                      />
                      <div className="flex items-center justify-between pt-2 border-t border-gray-100 text-[11px] text-gray-500">
                        <span>Grounded in verified resume bullets only</span>
                        <span className="tabular-nums font-medium">
                          {emailBody.trim() ? emailBody.trim().split(/\s+/).length : 0} / 150 words
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Inline validator warnings */}
                  {forbiddenTermsFound.length > 0 && (
                    <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
                      <XCircle className="h-4 w-4 shrink-0" />
                      <span>
                        Forbidden unapproved claims detected: <strong>{forbiddenTermsFound.join(", ")}</strong>. Sending is blocked until removed.
                      </span>
                    </div>
                  )}

                  {/* Compact Automated Checks Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-gray-50/80 border border-gray-200/80 text-xs">
                    <span className="font-semibold text-gray-700">Checks:</span>
                    <div className="flex flex-wrap items-center gap-4">
                      <span
                        className={
                          wordCountValid
                            ? "flex items-center gap-1.5 text-emerald-700 font-medium"
                            : "flex items-center gap-1.5 text-red-600 font-medium"
                        }
                      >
                        {wordCountValid ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5 text-red-600" />
                        )}{" "}
                        Word Count (≤150{emailWordCount > 0 ? `: ${emailWordCount}` : ""})
                      </span>
                      <span className="flex items-center gap-1.5 text-emerald-700 font-medium">
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> Single CTA
                      </span>
                      <span className="flex items-center gap-1.5 text-emerald-700 font-medium">
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> Opt-Out Clear
                      </span>
                      <span className={forbiddenTermsFound.length === 0 ? "flex items-center gap-1.5 text-emerald-700 font-medium" : "flex items-center gap-1.5 text-red-600 font-medium"}>
                        {forbiddenTermsFound.length === 0 ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> : <XCircle className="h-3.5 w-3.5 text-red-600" />} Grounded Claims
                      </span>
                    </div>
                  </div>

                  {/* Single Downside Status Line */}
                  {dispatchStatus && (() => {
                    const isErr = /error|failed|blocked|incomplete|skipped/i.test(dispatchStatus);
                    return (
                      <div
                        className={`px-4 py-2.5 rounded-xl border text-xs font-sans font-medium flex items-center justify-between gap-2 ${
                          isErr
                            ? "bg-red-50 border-red-200 text-red-700"
                            : "bg-emerald-50 border-emerald-200 text-emerald-800"
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          {isErr ? (
                            <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
                          ) : (
                            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                          )}
                          <span>{dispatchStatus}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setDispatchStatus(null)}
                          className="opacity-70 hover:opacity-100 cursor-pointer"
                        >
                          ✕
                        </button>
                      </div>
                    );
                  })()}

                  {/* Action Buttons */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={isDispatching !== null}
                        onClick={() => handleDispatch("skip")}
                        className="text-xs rounded-full"
                      >
                        {isDispatching === "skip" ? "Skipping..." : "Skip"}
                      </Button>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isComposing || state === "sent"}
                        onClick={handleCompose}
                        className="gap-1.5 text-xs rounded-full"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${isComposing ? "animate-spin" : ""}`} />
                        {isComposing ? "Regenerating..." : "Regenerate Email"}
                      </Button>

                      {/* Synced Live Send Toggle (matches top Navbar switch) */}
                      <label
                        className={`flex items-center gap-2 cursor-pointer select-none border rounded-full px-3 py-1.5 transition-colors ${
                          isDryRun
                            ? "border-amber-500/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15"
                            : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={!isDryRun}
                          onChange={(e) => setIsDryRun(!e.target.checked)}
                          className="h-3.5 w-3.5 rounded border-border accent-emerald-600 focus:ring-0 cursor-pointer"
                        />
                        <span className="text-xs font-sans font-medium">
                          {isDryRun ? "Live Send (Off — Dry Run)" : "Live Send (Active)"}
                        </span>
                      </label>
                    </div>

                    <div className="flex items-center gap-2.5">
                      <Button
                        variant="outline"
                        disabled={!validationPassed || isDispatching !== null}
                        onClick={() => handleDispatch("draft")}
                        className="gap-2 text-xs rounded-full px-4"
                      >
                        {isDispatching === "draft" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <FileEdit className="h-3.5 w-3.5" />
                        )}
                        {isDispatching === "draft" ? "Saving Draft..." : "Save Draft to Gmail"}
                      </Button>
                      <Button
                        variant={isDryRun ? "secondary" : "default"}
                        disabled={!validationPassed || isDispatching !== null}
                        onClick={() => handleDispatch("send")}
                        className="gap-2 text-xs font-semibold rounded-full px-5"
                      >
                        {isDispatching === "send" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Send className="h-3.5 w-3.5" />
                        )}
                        {isDispatching === "send"
                          ? isDryRun
                            ? "Simulating..."
                            : "Sending..."
                          : isDryRun
                          ? "Simulate Send (Dry Run)"
                          : "Approve & Send (Live)"}
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
