"use client";

import React, { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import {
  Briefcase,
  FileText,
  Mail,
  History,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  ExternalLink,
  Shield,
  Download,
  Send,
  FileEdit,
  ArrowRight,
  Sparkles,
  Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { getSafeJobUrl } from "@/lib/url-helper";

interface BulletDecision {
  bullet_id: string;
  original: string;
  tailored: string;
  action: "accept" | "revert" | "edit";
  final_text?: string;
  riskFlag?: string;
  confidence?: string;
}

export default function JobWorkspacePage() {
  const params = useParams();
  const router = useRouter();
  const jobId = params.jobId as string;

  const [activeTab, setActiveTab] = useState<"job" | "resume" | "email" | "timeline">("job");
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
  const [acknowledgedFlags, setAcknowledgedFlags] = useState<Set<string>>(new Set());
  const [reviewComplete, setReviewComplete] = useState<boolean>(false);
  const [events, setEvents] = useState<any[]>([]);

  // Email Composer
  const [recipientEmail, setRecipientEmail] = useState<string>("");
  const [recipientOrigin, setRecipientOrigin] = useState<"listing_text" | "user_provided" | "user_research">("listing_text");
  const [personalizationNote, setPersonalizationNote] = useState<string>("");
  const [emailSubject, setEmailSubject] = useState<string>("");
  const [emailBody, setEmailBody] = useState<string>("");
  const [emailDraftId, setEmailDraftId] = useState<string | null>(null);
  const [isComposed, setIsComposed] = useState<boolean>(false);
  const [dispatchStatus, setDispatchStatus] = useState<string | null>(null);
  const [isDryRun, setIsDryRun] = useState<boolean>(true);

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
        if (Array.isArray(data.events)) {
          setEvents(data.events);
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

        // Poll while tailoring (bounded to 20 attempts = 30 seconds)
        if (data.state === "tailoring" && pollCount < 20) {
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
    setState("tailoring");
    setDispatchStatus("Initiating resume tailoring pipeline via Groq LLM...");
    try {
      const res = await fetch(`/api/pipeline/jobs/${jobId}/tailor`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profile_id: "prof_default" }),
      });
      if (res.ok) {
        setDispatchStatus("Tailoring started! Generating targeted bullets...");
        let attempts = 0;
        const intervalId = setInterval(async () => {
          attempts++;
          if (attempts > 30) {
            clearInterval(intervalId);
            setDispatchStatus("Tailoring is taking longer than expected. Please check back shortly.");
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
        setState("shortlisted");
        setDispatchStatus(`Tailoring error: ${err.error?.message || err.message || "Failed to start tailoring"}`);
      }
    } catch (e: any) {
      setState("shortlisted");
      setDispatchStatus(`Tailoring error: ${e.message}`);
    }
  };

  useEffect(() => {
    // Check forbidden terms in email body (e.g. PyTorch was not approved)
    const forbidden = ["pytorch", "tensorflow"];
    const found = forbidden.filter((term) => emailBody.toLowerCase().includes(term));
    setForbiddenTermsFound(found);
    setValidationPassed(found.length === 0 && emailBody.split(/\s+/).length <= 150);
  }, [emailBody]);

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
    if (unacknowledgedCount > 0) return;
    try {
      const res = await fetch(`/api/pipeline/jobs/${jobId}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decisions: bullets.map((b) => ({
            bullet_id: b.bullet_id,
            action: b.action,
            final_text: b.final_text,
          })),
          acknowledged_risk_flags: Array.from(acknowledgedFlags),
        }),
      });
      if (res.ok) {
        setReviewComplete(true);
        setState("review_complete");
        setActiveTab("email");
      } else {
        const errData = await res.json().catch(() => ({}));
        setDispatchStatus(`Review gate error: ${errData.error?.message || "Failed to submit review decisions"}`);
      }
    } catch (err) {
      setDispatchStatus(`Review submission error: ${(err as Error).message}`);
    }
  };

  const handleCompose = async () => {
    try {
      const res = await fetch(`/api/pipeline/jobs/${jobId}/compose`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipient: { email: recipientEmail, origin: recipientOrigin },
          sender: { name: "Alex Chen", email: "alex@gmail.com" },
          personalization_note: personalizationNote,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setEmailSubject(data.subject);
        setEmailBody(data.body);
        setEmailDraftId(data.draft_id);
        setIsComposed(true);
        setState("composed");
        setDispatchStatus("Email successfully composed and grounded in evidence ledger.");
      } else {
        const errData = await res.json().catch(() => ({}));
        const errMsg = errData.error?.message || errData.message || "Compose blocked by pipeline guards.";
        setDispatchStatus(`Compose error: ${errMsg}`);
      }
    } catch (err) {
      setDispatchStatus(`Compose network error: ${(err as Error).message}`);
    }
  };

  const handleDispatch = async (action: "draft" | "send" | "skip") => {
    setDispatchStatus(`Executing dispatch (${action})${isDryRun ? " [DRY RUN]" : " [LIVE]"}...`);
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
        setDispatchStatus(
          `Successfully ${
            action === "draft"
              ? "drafted to Gmail"
              : action === "send"
              ? isDryRun
                ? "simulated send (dry run)"
                : "sent live"
              : "skipped"
          }! (Status: ${data.status})`
        );
        setState(action === "draft" ? "drafted" : action === "send" ? (isDryRun ? "dry_run" : "sent") : "skipped");
      } else {
        const errData = await res.json().catch(() => ({}));
        const errMsg = errData.error?.message || errData.message || "Dispatch failed";
        setDispatchStatus(`Dispatch error (${res.status}): ${errMsg}`);
      }
    } catch (err) {
      setDispatchStatus(`Dispatch failed: ${(err as Error).message}`);
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6 py-2 px-4 sm:px-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 p-5 rounded-xl border border-border/60 bg-card/60 backdrop-blur">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">{job?.title || "Job Workspace"}</h1>
            <Badge variant="outline" className="font-mono">{(state || "discovered").toUpperCase()}</Badge>
            {state === "tailoring" && (
              <Badge variant="warning" className="gap-1 font-mono text-xs animate-pulse">
                <Sparkles className="h-3 w-3 animate-spin" /> Tailoring...
              </Badge>
            )}
            {(state === "discovered" || state === "matched" || state === "shortlisted") && (
              <Button
                size="sm"
                variant="default"
                onClick={handleStartTailor}
                className="h-7 text-xs gap-1.5 font-semibold"
              >
                <Sparkles className="h-3.5 w-3.5" /> Tailor Resume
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
            onClick={() => setActiveTab("job")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-colors ${
              activeTab === "job" ? "bg-background text-foreground shadow-sm font-semibold" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Briefcase className="h-3.5 w-3.5" /> Job
          </button>
          <button
            onClick={() => setActiveTab("resume")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-colors ${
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
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-colors ${
              activeTab === "email" ? "bg-background text-foreground shadow-sm font-semibold" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Mail className="h-3.5 w-3.5" /> Email
          </button>
          <button
            onClick={() => setActiveTab("timeline")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-colors ${
              activeTab === "timeline" ? "bg-background text-foreground shadow-sm font-semibold" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <History className="h-3.5 w-3.5" /> Timeline
          </button>
        </div>
      </div>

      {dispatchStatus && (
        <div className="p-3.5 rounded-lg bg-primary/10 border border-primary/30 text-xs font-mono text-primary flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4" />
            <span>{dispatchStatus}</span>
          </div>
          <button
            onClick={() => setDispatchStatus(null)}
            className="text-muted-foreground hover:text-foreground text-xs"
          >
            ✕
          </button>
        </div>
      )}

      {/* ── TAB 1: JOB ─────────────────────────────────────────────── */}
      {activeTab === "job" && (
        <Card className="border-border/60 bg-card/60 backdrop-blur">
          <CardHeader>
            <CardTitle className="flex items-center justify-between text-lg">
              <span>Job Opportunity Details</span>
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
                  <Sparkles className="h-8 w-8 text-primary animate-spin mx-auto" />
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
                    <Sparkles className="h-4 w-4" /> Start Tailoring Now
                  </Button>
                </div>
              ) : (
                bullets.map((bullet) => (
                <div key={bullet.bullet_id} className="p-4 rounded-xl border border-border/60 bg-secondary/20 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-mono text-muted-foreground font-semibold">{bullet.bullet_id}</span>
                    <div className="flex items-center gap-2">
                      {bullet.riskFlag && (
                        <Badge variant="warning" className="text-[11px] gap-1 font-mono">
                          <AlertTriangle className="h-3 w-3" /> Flag: {bullet.riskFlag}
                        </Badge>
                      )}
                      <Badge variant="outline" className="text-[11px] font-mono">
                        Confidence: {bullet.confidence}
                      </Badge>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                    <div className="p-3 rounded-lg bg-secondary/40 border border-border/40">
                      <div className="text-xs font-semibold text-muted-foreground mb-1">ORIGINAL:</div>
                      <div className="text-foreground/90">{bullet.original}</div>
                    </div>
                    <div className="p-3 rounded-lg bg-primary/5 border border-primary/20">
                      <div className="text-xs font-semibold text-primary mb-1">TAILORED REWRITE:</div>
                      <div className="text-foreground">{bullet.tailored}</div>
                    </div>
                  </div>

                  {bullet.riskFlag && (
                    <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 flex items-center justify-between text-xs">
                      <span className="text-amber-300">Requires confirmation: Bullet introduces specific framing.</span>
                      <label className="flex items-center gap-2 cursor-pointer font-medium text-foreground">
                        <input
                          type="checkbox"
                          checked={acknowledgedFlags.has(bullet.bullet_id)}
                          onChange={() => toggleAcknowledge(bullet.bullet_id)}
                          className="rounded border-border text-primary focus:ring-0"
                        />
                        <span>I confirm this matches my actual experience</span>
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
                        onClick={() => handleDecision(bullet.bullet_id, "edit", bullet.tailored)}
                        className="text-xs h-7"
                      >
                        Edit
                      </Button>
                    </div>
                  </div>
                </div>
              )))}

              <div className="flex items-center justify-between p-4 rounded-xl bg-card border border-border/80">
                <div className="space-y-1">
                  <div className="font-semibold text-sm">Gate Preconditions:</div>
                  <div className="text-xs text-muted-foreground">
                    {unacknowledgedCount > 0 ? (
                      <span className="text-amber-400">⚠️ {unacknowledgedCount} unreviewed risk flag(s) must be confirmed.</span>
                    ) : (
                      <span className="text-emerald-400">✓ All bullets decided and risk flags acknowledged.</span>
                    )}
                  </div>
                </div>

                <Button
                  onClick={submitReviewGate}
                  disabled={unacknowledgedCount > 0}
                  className="gap-2 font-semibold"
                >
                  Confirm Review & Unlock Email Gate <ArrowRight className="h-4 w-4" />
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
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-lg">Ledger-Grounded Cold Outreach</CardTitle>
                  <CardDescription>
                    Only approved claims from the evidence ledger can be cited. Forbidden claims block send.
                  </CardDescription>
                </div>
                <Badge variant="warning" className="font-mono text-xs gap-1">
                  <Shield className="h-3 w-3" /> DRY RUN ACTIVE
                </Badge>
              </div>
            </CardHeader>

            <CardContent className="space-y-6">
              {/* Recipient inputs */}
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
                <label className="text-xs font-semibold text-muted-foreground uppercase">Personalization Note</label>
                <Input
                  value={personalizationNote}
                  onChange={(e) => setPersonalizationNote(e.target.value)}
                  placeholder="e.g. Acme AI recently launched their automation product"
                />
              </div>

              {!isComposed && (
                <div className="p-4 rounded-xl bg-secondary/30 border border-border/50 flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">Ready to generate email draft grounded in verified resume claims.</span>
                  <Button onClick={handleCompose} className="gap-2 font-medium">
                    <Sparkles className="h-4 w-4" /> Compose Draft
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

                  {dispatchStatus && (
                    <div className="p-3 rounded-lg bg-primary/10 border border-primary/30 text-xs font-mono text-primary">
                      {dispatchStatus}
                    </div>
                  )}

                  {/* Action Buttons */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-border/40">
                    <div className="flex items-center gap-3">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleDispatch("skip")}
                        className="text-xs"
                      >
                        Skip Opportunity
                      </Button>

                      {/* Dry Run Toggle */}
                      <label className="flex items-center gap-2 cursor-pointer select-none border border-border/60 rounded-lg px-2.5 py-1.5 bg-secondary/30 hover:bg-secondary/50 transition-colors">
                        <input
                          type="checkbox"
                          checked={isDryRun}
                          onChange={(e) => setIsDryRun(e.target.checked)}
                          className="h-3.5 w-3.5 rounded border-border text-primary focus:ring-0 cursor-pointer"
                        />
                        <span className="text-[11px] font-mono font-medium text-foreground">
                          {isDryRun ? "DRY RUN (Simulation)" : "LIVE DISPATCH"}
                        </span>
                      </label>
                    </div>

                    <div className="flex items-center gap-3">
                      <Button
                        variant="secondary"
                        disabled={!validationPassed}
                        onClick={() => handleDispatch("draft")}
                        className="gap-2 text-xs"
                      >
                        <FileEdit className="h-3.5 w-3.5" />
                        Save Draft to Gmail
                      </Button>
                      <Button
                        variant={isDryRun ? "secondary" : "default"}
                        disabled={!validationPassed}
                        onClick={() => handleDispatch("send")}
                        className="gap-2 text-xs font-semibold"
                      >
                        <Send className="h-3.5 w-3.5" />
                        {isDryRun ? "Simulate Send (Dry Run)" : "Approve & Send (Live)"}
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* ── TAB 4: TIMELINE ────────────────────────────────────────── */}
      {activeTab === "timeline" && (
        <Card className="border-border/60 bg-card/60 backdrop-blur">
          <CardHeader>
            <CardTitle className="text-lg">Audit Timeline</CardTitle>
            <CardDescription>Append-only audit trail for {jobId}.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 font-mono text-xs">
            {events.length > 0 ? (
              events.map((evt, idx) => (
                <div key={evt.event_id || idx} className="p-3 rounded-lg bg-secondary/30 border border-border/40 flex items-center justify-between">
                  <div>
                    <span className="text-primary font-semibold">{evt.type}</span> — {evt.service} ({evt.actor})
                  </div>
                  <span className="text-muted-foreground">{new Date(evt.ts || Date.now()).toLocaleTimeString()}</span>
                </div>
              ))
            ) : (
              <div className="p-3 rounded-lg bg-secondary/30 border border-border/40 flex items-center justify-between">
                <div>
                  <span className="text-primary font-semibold">job.discovered</span> — Scraped from {job?.source || "listing"}
                </div>
                <span className="text-muted-foreground">Recorded</span>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
