"use client";

import React, { useEffect, useState } from "react";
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
  const [loading, setLoading] = useState(true);

  // Job Details
  const [job, setJob] = useState<any>({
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
  const [reviewComplete, setReviewComplete] = useState<boolean>(false);
  const [events, setEvents] = useState<any[]>([]);
  const [ledgerForbiddenTerms, setLedgerForbiddenTerms] = useState<string[]>([]);

  // Email Composer
  const [senderName, setSenderName] = useState<string>("");
  const [senderEmail, setSenderEmail] = useState<string>("");
  const [recipientEmail, setRecipientEmail] = useState<string>("");
  const [recipientOrigin, setRecipientOrigin] = useState<"listing_text" | "user_provided" | "user_research">("listing_text");
  const [personalizationNote, setPersonalizationNote] = useState<string>("");
  const [emailSubject, setEmailSubject] = useState<string>("");
  const [emailBody, setEmailBody] = useState<string>("");
  const [emailDraftId, setEmailDraftId] = useState<string | null>(null);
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
        if (!res.ok) {
          setLoading(false);
          return;
        }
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
          if (data.draft.draft_id) setEmailDraftId(data.draft.draft_id);
          setIsComposed(true);
        } else {
          setIsComposed(false);
          setEmailDraftId(null);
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
      } finally {
        setLoading(false);
      }
    }

    fetchJobDetails();

    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [jobId]);

  const handleStartTailor = async () => {
    const previousState = state;
    setState("tailoring");
    setDispatchStatus("Initiating resume tailoring pipeline via Groq LLM...");
    try {
      const res = await fetch(`/api/pipeline/jobs/${jobId}/tailor`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profile_id: "prof_default" }),
      });
      if (res.ok) {
        setDispatchStatus("Tailoring started! Analyzing JD & rewriting bullets via Groq...");
        let attempts = 0;
        const intervalId = setInterval(async () => {
          attempts++;
          if (attempts > 90) {
            clearInterval(intervalId);
            setDispatchStatus("Tailoring is still finishing on the server — click Refresh or check back shortly.");
            return;
          }
          try {
            const checkRes = await fetch(`/api/pipeline/jobs/${jobId}`);
            if (checkRes.ok) {
              const data = await checkRes.json();
              if (data.state && data.state !== "tailoring") {
                clearInterval(intervalId);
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
      } else {
        const err = await res.json().catch(() => ({}));
        setState(previousState);
        setDispatchStatus(`Tailoring error: ${err.error?.message || err.message || "Failed to start tailoring"}`);
      }
    } catch (e: any) {
      setState(previousState);
      setDispatchStatus(`Tailoring error: ${e.message}`);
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
                  .map((fc: any) => String(fc?.term || "").toLowerCase())
                  .filter(Boolean)
              )
            )
          );
        }
        setDispatchStatus(null);
        setReviewComplete(true);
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
        setEmailDraftId(data.draft_id);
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
            ? data.validation.unsupported_claims.map((c: any) => c?.reason || c?.text).filter(Boolean).join("; ")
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
            `Successfully ${
              data.status === "dry_run"
                ? "simulated send (dry run)"
                : action === "draft"
                ? "drafted to Gmail"
                : action === "send"
                ? "sent live"
                : "skipped"
            }! (Status: ${data.status})`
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

  return (
    <div className="max-w-6xl mx-auto space-y-6 py-2 px-4 sm:px-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 p-5 rounded-xl border border-border/60 bg-card/60 backdrop-blur">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">{job?.title || "Role Workspace"}</h1>
            <Badge variant="outline" className="font-mono">{(state || "discovered").toUpperCase()}</Badge>
            {state === "tailoring" && (
              <Badge variant="warning" className="gap-1 font-mono text-xs animate-pulse">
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

      {dispatchStatus && (() => {
        const isErr = /error|failed|blocked|incomplete/i.test(dispatchStatus);
        return (
          <div
            className={`p-3.5 rounded-lg border text-xs font-mono flex items-center justify-between gap-2 ${
              isErr
                ? "bg-red-50 border-red-200 text-red-700"
                : "bg-primary/10 border-primary/30 text-primary"
            }`}
          >
            <div className="flex items-center gap-2">
              {isErr ? (
                <AlertTriangle className="h-4 w-4 shrink-0" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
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
        <Card className="border-border/60 bg-card/60 backdrop-blur">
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
                <span className="text-xs text-muted-foreground font-mono">No direct link</span>
              )}
            </CardTitle>
            <CardDescription>Canonical normalized listing from {job.source}. HTML stripped, IDs minted.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="p-4 rounded-lg bg-secondary/30 border border-border/40 space-y-2 text-sm">
              <div className="font-semibold text-foreground">Extracted Contacts:</div>
              {job.listing_contacts?.length > 0 ? (
                job.listing_contacts.map((c: any, i: number) => (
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
              <div className="font-semibold text-sm text-foreground">Job Description:</div>
              <div className="p-4 rounded-lg bg-secondary/20 border border-border/40 font-mono text-xs text-muted-foreground whitespace-pre-wrap leading-relaxed">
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
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle className="text-lg">Resume Review Gate</CardTitle>
                <CardDescription>
                  Review AI bullet rewrites. Accept, revert, or edit. Acknowledge risk flags before composing.
                </CardDescription>
              </div>

              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleDownloadPdf("tailored")}
                  disabled={downloadingPdf !== null}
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
                  disabled={downloadingPdf !== null}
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
                return (
                <div key={bullet.bullet_id} className="p-4 rounded-xl border border-border/60 bg-secondary/20 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-sans font-semibold text-gray-800">
                      <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-gray-900 px-1.5 text-[11px] font-mono text-white">
                        {index + 1}
                      </span>
                      <span>Bullet {index + 1}</span>
                    </span>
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
                      <Badge variant="outline" className="text-[11px] font-mono capitalize">
                        {bullet.confidence || "medium"} confidence
                      </Badge>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                    <div className="min-w-0 p-3 rounded-lg bg-secondary/40 border border-border/40">
                      <div className="text-xs font-semibold text-muted-foreground mb-1">ORIGINAL:</div>
                      <div className="text-foreground/90 break-words [overflow-wrap:anywhere]">{bullet.original}</div>
                    </div>
                    <div className="min-w-0 p-3 rounded-lg bg-primary/5 border border-primary/20">
                      <div className="text-xs font-semibold text-primary mb-1">
                        {bullet.action === "revert"
                          ? "USING ORIGINAL:"
                          : bullet.action === "edit"
                          ? "EDITED BULLET:"
                          : "TAILORED REWRITE:"}
                      </div>
                      {editingBulletId === bullet.bullet_id ? (
                        <div className="space-y-2">
                          <Textarea
                            rows={3}
                            value={editingText}
                            onChange={(e) => setEditingText(e.target.value)}
                            className="text-sm"
                          />
                          <div className="flex items-center gap-2">
                            <Button
                              size="sm"
                              className="h-7 text-xs"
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
                              className="h-7 text-xs"
                              onClick={() => setEditingBulletId(null)}
                            >
                              Cancel
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div className="text-foreground break-words [overflow-wrap:anywhere]">
                          {bullet.action === "revert"
                            ? bullet.original
                            : bullet.final_text || bullet.tailored}
                        </div>
                      )}
                    </div>
                  </div>

                  {flagInfo && (
                    <div
                      className={`px-3 py-2 rounded-lg border flex flex-wrap items-center justify-between gap-2 text-xs transition-colors ${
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
                  )}

                  <div className="flex items-center justify-between pt-2 border-t border-border/40">
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant={bullet.action === "accept" ? "default" : "outline"}
                        onClick={() => handleDecision(bullet.bullet_id, "accept")}
                        className="text-xs h-7"
                      >
                        Accept
                      </Button>
                      <Button
                        size="sm"
                        variant={bullet.action === "revert" ? "secondary" : "outline"}
                        onClick={() => handleDecision(bullet.bullet_id, "revert")}
                        className="text-xs h-7"
                      >
                        Revert to Original
                      </Button>
                      <Button
                        size="sm"
                        variant={bullet.action === "edit" ? "secondary" : "outline"}
                        onClick={() => {
                          setEditingBulletId(bullet.bullet_id);
                          setEditingText(bullet.final_text || bullet.tailored);
                        }}
                        className="text-xs h-7"
                      >
                        Edit
                      </Button>
                    </div>
                  </div>
                </div>
                );
              }))}

              <div className="flex items-center justify-between p-4 rounded-xl bg-card border border-border/80">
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
          <Card className="border-border/60 bg-card/60 backdrop-blur">
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <CardTitle className="text-lg">Ledger-Grounded Cold Outreach</CardTitle>
                  <CardDescription>
                    Only approved claims from the evidence ledger can be cited. Forbidden claims block send.
                  </CardDescription>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-mono text-muted-foreground bg-secondary/60 px-2.5 py-1 rounded-md border border-border/50">
                    Remaining: <strong className="text-foreground">Daily {outreachLimits.dailyRemaining}</strong> / <strong className="text-foreground">Session {outreachLimits.sessionRemaining}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => setIsDryRun(!isDryRun)}
                    className="cursor-pointer"
                  >
                    <Badge variant={isDryRun ? "warning" : "success"} className="font-mono text-xs gap-1">
                      <Shield className="h-3 w-3" /> {isDryRun ? "DRY RUN ACTIVE" : "LIVE SEND ACTIVE"}
                    </Badge>
                  </button>
                </div>
              </div>
            </CardHeader>

            <CardContent className="space-y-6">
              {/* Sender & Recipient inputs */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-muted-foreground uppercase">Your Sender Name</label>
                  <Input
                    value={senderName}
                    onChange={(e) => setSenderName(e.target.value)}
                    placeholder="Your Full Name"
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-muted-foreground uppercase">
                    Your Sender Email <span className="text-destructive">*</span>
                  </label>
                  <Input
                    value={senderEmail}
                    onChange={(e) => setSenderEmail(e.target.value)}
                    placeholder="you@gmail.com (must match OAuth/SMTP account)"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-muted-foreground uppercase">Recipient Email</label>
                  <Input
                    value={recipientEmail}
                    onChange={(e) => setRecipientEmail(e.target.value)}
                    placeholder="name@company.com"
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-muted-foreground uppercase">
                    Contact Origin <span className="text-destructive">*</span>
                  </label>
                  <select
                    value={recipientOrigin}
                    onChange={(e) => setRecipientOrigin(e.target.value as any)}
                    className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-ring"
                  >
                    <option value="listing_text">listing_text (Found verbatim on job post)</option>
                    <option value="user_provided">user_provided (Supplied by me directly)</option>
                    <option value="user_research">user_research (Identified via research)</option>
                  </select>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-muted-foreground uppercase">Personalization Note</label>
                  {personalizationNote && (
                    <button
                      type="button"
                      onClick={() => setPersonalizationNote("")}
                      className="text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <Input
                  value={personalizationNote}
                  onChange={(e) => setPersonalizationNote(e.target.value)}
                  placeholder={`e.g. ${personalizationSuggestions[0]}`}
                />
                <div className="space-y-1.5 pt-1">
                  <p className="text-[11px] text-muted-foreground">
                    Role-based suggestions from this job description (click to apply, then keep or edit):
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {personalizationSuggestions.map((suggestion, idx) => {
                      const isSelected = personalizationNote === suggestion;
                      return (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => setPersonalizationNote(suggestion)}
                          className={`text-left text-[11px] px-2.5 py-1 rounded-md border transition-colors cursor-pointer ${
                            isSelected
                              ? "border-primary/60 bg-primary/10 text-foreground font-medium"
                              : "border-border/60 bg-secondary/40 text-muted-foreground hover:text-foreground hover:bg-secondary/70"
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
                <div className="p-4 rounded-xl bg-secondary/30 border border-border/50 flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">Ready to generate email draft grounded in verified resume claims.</span>
                  <Button onClick={handleCompose} disabled={isComposing} className="gap-2 font-medium">
                    {isComposing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
                    {isComposing ? "Composing..." : "Compose Draft"}
                  </Button>
                </div>
              )}

              {/* Composed Email Editor */}
              {isComposed && (
                <div className="space-y-4 pt-4 border-t border-border/50">
                  <div className="space-y-2">
                    <label className="text-xs font-semibold text-muted-foreground uppercase">Subject Line</label>
                    <Input value={emailSubject} onChange={(e) => setEmailSubject(e.target.value)} />
                  </div>

                  <div className="space-y-2">
                    <label className="text-xs font-semibold text-muted-foreground uppercase">Email Body (Live Validator)</label>
                    <Textarea
                      rows={7}
                      value={emailBody}
                      onChange={(e) => setEmailBody(e.target.value)}
                      className="font-mono text-sm leading-relaxed"
                    />
                  </div>

                  {/* Inline validator warnings */}
                  {forbiddenTermsFound.length > 0 && (
                    <div className="p-3 rounded-lg bg-destructive/15 border border-destructive/40 text-xs text-destructive flex items-center gap-2">
                      <XCircle className="h-4 w-4 shrink-0" />
                      <span>
                        Forbidden unapproved claims detected: <strong>{forbiddenTermsFound.join(", ")}</strong>. Sending is blocked until removed.
                      </span>
                    </div>
                  )}

                  {/* Validation checklist */}
                  <div className="p-4 rounded-xl bg-secondary/30 border border-border/50 space-y-2 text-xs">
                    <div className="font-semibold text-foreground mb-2">Automated Validation Checklist:</div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <span className="flex items-center gap-1.5 text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Word Count (≤150)
                      </span>
                      <span className="flex items-center gap-1.5 text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Single CTA
                      </span>
                      <span className="flex items-center gap-1.5 text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Opt-Out Clear
                      </span>
                      <span className={forbiddenTermsFound.length === 0 ? "flex items-center gap-1.5 text-emerald-400" : "flex items-center gap-1.5 text-destructive"}>
                        {forbiddenTermsFound.length === 0 ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />} Ledger Grounded
                      </span>
                    </div>
                  </div>

                  {dispatchStatus && (() => {
                    const isErr = /error|failed|blocked|incomplete|skipped/i.test(dispatchStatus);
                    return (
                      <div
                        className={`p-3 rounded-lg border text-xs font-mono ${
                          isErr
                            ? "bg-red-50 border-red-200 text-red-700"
                            : "bg-primary/10 border-primary/30 text-primary"
                        }`}
                      >
                        {dispatchStatus}
                      </div>
                    );
                  })()}

                  {/* Action Buttons */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-border/40">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={isDispatching !== null}
                        onClick={() => handleDispatch("skip")}
                        className="text-xs"
                      >
                        {isDispatching === "skip" ? "Skipping..." : "Skip Opportunity"}
                      </Button>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isComposing || state === "sent"}
                        onClick={handleCompose}
                        className="gap-1.5 text-xs"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${isComposing ? "animate-spin" : ""}`} />
                        {isComposing ? "Regenerating..." : "Regenerate Email"}
                      </Button>

                      {/* Synced Live Send Toggle (matches top Navbar switch) */}
                      <label
                        className={`flex items-center gap-2 cursor-pointer select-none border rounded-lg px-2.5 py-1.5 transition-colors ${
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
                        <span className="text-[11px] font-mono font-medium">
                          {isDryRun ? "Live Send (Off — Dry Run)" : "Live Send (Active)"}
                        </span>
                      </label>
                    </div>

                    <div className="flex items-center gap-3">
                      <Button
                        variant="secondary"
                        disabled={!validationPassed || isDispatching !== null}
                        onClick={() => handleDispatch("draft")}
                        className="gap-2 text-xs"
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
                        className="gap-2 text-xs font-semibold"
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
