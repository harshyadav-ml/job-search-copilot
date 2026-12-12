"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Briefcase,
  ArrowUpRight,
  Clock,
  AlertCircle,
  CheckCircle2,
  Search,
  Loader2,
  FileText,
  Mail,
  RotateCcw,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { usePipeline } from "@/context/PipelineContext";

interface PipelineJobItem {
  job_id: string;
  state: string;
  profile_id?: string;
  run_id?: string;
  draft_id?: string;
  match_score?: number | null;
  last_error?: string | null;
  updated_at?: string;
  title?: string;
  company?: string;
  location?: string;
  source?: string;
  url?: string;
  apply_url?: string;
}

type StageFilter = "all" | "review" | "in_progress" | "outreach" | "failed";

function formatErrorSummary(rawError: string | null | undefined): string {
  if (!rawError) return "Step needs attention — click Retry or open workspace.";
  const text = typeof rawError === "string" ? rawError.trim() : String(rawError);
  if (text.startsWith("[") && text.includes("invalid_type")) {
    return "Previous tailoring run data was incomplete — click Retry to regenerate.";
  }
  if (/not found/i.test(text) && /run_/i.test(text)) {
    return "Previous run expired — click Retry to start a fresh tailoring run.";
  }
  return text.length > 140 ? text.slice(0, 137) + "..." : text;
}

export default function JobsIndexPage() {
  const router = useRouter();
  const { isSearching, progressText, searchStatus } = usePipeline();
  const [jobs, setJobs] = useState<PipelineJobItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [stageFilter, setStageFilter] = useState<StageFilter>("all");
  const [busyJobIds, setBusyJobIds] = useState<Set<string>>(new Set());
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const liveRefreshRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isFetchingRef = useRef<boolean>(false);

  const loadInbox = useCallback(async () => {
    if (isFetchingRef.current) return;
    isFetchingRef.current = true;
    try {
      const [jobsRes, inboxRes] = await Promise.all([
        fetch("/api/pipeline/jobs?limit=500", { cache: "no-store" }),
        fetch("/api/pipeline/inbox", { cache: "no-store" }).catch(() => null),
      ]);

      if (jobsRes.status === 401 || inboxRes?.status === 401) {
        router.push("/unlock");
        return;
      }
      if (jobsRes.status === 429) {
        setActionMessage("Rate limit reached while loading jobs. Please wait a moment.");
        return;
      }
      if (!jobsRes.ok) {
        setActionMessage(`Could not load pipeline jobs (HTTP ${jobsRes.status}).`);
        return;
      }

      const mergedMap = new Map<string, PipelineJobItem>();

      const data = await jobsRes.json();
      if (data.jobs && Array.isArray(data.jobs)) {
        for (const j of data.jobs as PipelineJobItem[]) {
          if (
            j.state !== "discovered" &&
            j.state !== "matched" &&
            j.state !== "skipped" &&
            !j.job_id.startsWith("job_test_")
          ) {
            mergedMap.set(j.job_id, j);
          }
        }
      }

      if (inboxRes && inboxRes.ok) {
        const inboxData = await inboxRes.json();
        if (inboxData.inbox && Array.isArray(inboxData.inbox)) {
          for (const item of inboxData.inbox as PipelineJobItem[]) {
            if (item.job_id.startsWith("job_test_")) continue;
            const existing = mergedMap.get(item.job_id);
            if (!existing) {
              mergedMap.set(item.job_id, item);
            }
          }
        }
      }

      const statePriority: Record<string, number> = {
        tailoring: 0,
        tailored: 1,
        review_complete: 2,
        composed: 3,
        compose_blocked: 4,
        shortlisted: 5,
        approved: 6,
        drafted: 7,
        sent: 8,
        replied: 9,
        opted_out: 10,
        tailor_failed: 11,
      };

      const sorted = Array.from(mergedMap.values()).sort((a, b) => {
        const pDiff = (statePriority[a.state] ?? 99) - (statePriority[b.state] ?? 99);
        if (pDiff !== 0) return pDiff;
        const scoreDiff = (b.match_score ?? -1) - (a.match_score ?? -1);
        if (scoreDiff !== 0) return scoreDiff;
        const tA = a.updated_at ? new Date(a.updated_at).getTime() : 0;
        const tB = b.updated_at ? new Date(b.updated_at).getTime() : 0;
        return tB - tA;
      });

      setJobs(sorted);
    } catch (err) {
      setActionMessage((err as Error).message || "Network error while loading pipeline jobs.");
    } finally {
      isFetchingRef.current = false;
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    loadInbox();
  }, [loadInbox]);

  const hasActiveTailoring = jobs.some((j) => j.state === "tailoring");

  useEffect(() => {
    if (isSearching || hasActiveTailoring) {
      liveRefreshRef.current = setInterval(() => {
        loadInbox();
      }, 3000);
    } else if (liveRefreshRef.current) {
      clearInterval(liveRefreshRef.current);
      liveRefreshRef.current = null;
    }
    return () => {
      if (liveRefreshRef.current) {
        clearInterval(liveRefreshRef.current);
        liveRefreshRef.current = null;
      }
    };
  }, [isSearching, hasActiveTailoring, loadInbox]);

  const handleRetryTailor = async (job: PipelineJobItem) => {
    setBusyJobIds((prev) => new Set(prev).add(job.job_id));
    setActionMessage(null);
    try {
      const res = await fetch(`/api/pipeline/jobs/${job.job_id}/tailor`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profile_id: job.profile_id || "prof_default" }),
      });
      if (res.status === 401) {
        router.push("/unlock");
        return;
      }
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        setActionMessage(
          err?.error?.message || err?.message || `Could not restart tailoring (HTTP ${res.status}).`
        );
        return;
      }
      await loadInbox();
    } catch (err) {
      setActionMessage((err as Error).message || "Failed to retry tailoring.");
    } finally {
      setBusyJobIds((prev) => {
        const next = new Set(prev);
        next.delete(job.job_id);
        return next;
      });
    }
  };

  const handleRemoveFromQueue = async (jobId: string) => {
    setBusyJobIds((prev) => new Set(prev).add(jobId));
    setActionMessage(null);
    try {
      const res = await fetch(`/api/pipeline/jobs/${jobId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "skip" }),
      });
      if (res.status === 401) {
        router.push("/unlock");
        return;
      }
      if (res.ok) {
        setJobs((prev) => prev.filter((j) => j.job_id !== jobId));
      } else {
        const err = await res.json().catch(() => null);
        setActionMessage(err?.error?.message || "Could not remove this job right now.");
      }
    } catch (err) {
      setActionMessage((err as Error).message);
    } finally {
      setBusyJobIds((prev) => {
        const next = new Set(prev);
        next.delete(jobId);
        return next;
      });
    }
  };

  const outreachStates = ["composed", "compose_blocked", "approved", "drafted", "sent", "replied", "opted_out"];
  const counts = {
    all: jobs.length,
    review: jobs.filter((j) => j.state === "tailored" || j.state === "review_complete").length,
    in_progress: jobs.filter((j) => j.state === "tailoring" || j.state === "shortlisted").length,
    outreach: jobs.filter((j) => outreachStates.includes(j.state)).length,
    failed: jobs.filter((j) => j.state === "tailor_failed").length,
  };

  useEffect(() => {
    if (stageFilter === "failed" && counts.failed === 0) {
      setStageFilter("all");
    }
  }, [stageFilter, counts.failed]);

  const filteredJobs = jobs.filter((j) => {
    if (stageFilter === "all") return true;
    if (stageFilter === "review") return j.state === "tailored" || j.state === "review_complete";
    if (stageFilter === "in_progress") return j.state === "tailoring" || j.state === "shortlisted";
    if (stageFilter === "outreach") return outreachStates.includes(j.state);
    if (stageFilter === "failed") return j.state === "tailor_failed";
    return true;
  });

  const renderStagePill = (state: string) => {
    switch (state) {
      case "tailoring":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-amber-50 text-amber-700 border border-amber-200 whitespace-nowrap">
            <Loader2 className="h-3 w-3 animate-spin" /> Tailoring...
          </span>
        );
      case "shortlisted":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-700 border border-gray-200 whitespace-nowrap">
            <Clock className="h-3 w-3" /> Queued
          </span>
        );
      case "tailored":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-orange-50 text-[#c2410c] border border-orange-200 whitespace-nowrap">
            <FileText className="h-3 w-3" /> Review Resume
          </span>
        );
      case "review_complete":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200 whitespace-nowrap">
            <CheckCircle2 className="h-3 w-3" /> Ready for Email
          </span>
        );
      case "composed":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-blue-50 text-blue-700 border border-blue-200 whitespace-nowrap">
            <Mail className="h-3 w-3" /> Approval Pending
          </span>
        );
      case "approved":
      case "drafted":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200 whitespace-nowrap">
            <CheckCircle2 className="h-3 w-3" /> Draft Saved
          </span>
        );
      case "sent":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-100/80 text-emerald-800 border border-emerald-300 whitespace-nowrap">
            <CheckCircle2 className="h-3 w-3" /> Sent
          </span>
        );
      case "replied":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-100 text-emerald-900 border border-emerald-300 whitespace-nowrap">
            <CheckCircle2 className="h-3 w-3" /> Replied
          </span>
        );
      case "opted_out":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-700 border border-gray-200 whitespace-nowrap">
            <AlertCircle className="h-3 w-3" /> Opted Out
          </span>
        );
      case "tailor_failed":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-red-50 text-red-700 border border-red-200 whitespace-nowrap">
            <AlertCircle className="h-3 w-3" /> Failed
          </span>
        );
      case "compose_blocked":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-red-50 text-red-700 border border-red-200 whitespace-nowrap">
            <AlertCircle className="h-3 w-3" /> Email Blocked
          </span>
        );
      default:
        return (
          <Badge variant="outline" className="text-xs capitalize whitespace-nowrap">
            {state.replace(/_/g, " ")}
          </Badge>
        );
    }
  };

  const getPrimaryActionLabel = (state: string) => {
    if (state === "tailored") return "Review Resume";
    if (state === "review_complete") return "Compose Email";
    if (state === "composed") return "Approve & Send";
    if (state === "shortlisted") return "Open & Tailor";
    return "Open Workspace";
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6 py-4 px-4 sm:px-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground flex items-center gap-2">
            <Briefcase className="h-6 w-6 text-primary" />
            Tailoring &amp; Outreach
          </h1>
          <p className="text-muted-foreground text-sm">
            Review tailored resumes, draft founder outreach emails, and track delivery status.
          </p>
        </div>

        <Link
          href="/shortlist"
          className="inline-flex h-9 items-center gap-1.5 rounded-full border border-gray-200 bg-white px-4 text-xs font-medium text-gray-800 hover:bg-gray-50 hover:border-gray-300 transition-colors shadow-xs shrink-0"
        >
          <span>Discovered Opportunities</span>
          <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      {isSearching && (
        <div className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50/90 px-4 py-1.5 text-xs font-sans font-medium text-emerald-900">
          <span className="h-2 w-2 rounded-full bg-[#25D366] animate-pulse shrink-0" />
          <span>{progressText || searchStatus || "Scraping sources... New roles will appear shortly."}</span>
        </div>
      )}

      {actionMessage && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-medium text-red-700 flex items-center justify-between gap-2">
          <span>{actionMessage}</span>
          <button type="button" onClick={() => setActionMessage(null)} className="text-red-500 hover:text-red-700 cursor-pointer">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Stage Filter Tabs */}
      {jobs.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-gray-100/90 border border-gray-200/70 text-xs font-medium">
            {(
              [
                { id: "all", label: `All (${counts.all})` },
                { id: "review", label: `Ready to Review (${counts.review})` },
                { id: "in_progress", label: `In Progress (${counts.in_progress})` },
                { id: "outreach", label: `Outreach (${counts.outreach})` },
                ...(counts.failed > 0 ? [{ id: "failed", label: `Failed (${counts.failed})` }] : []),
              ] as Array<{ id: StageFilter; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStageFilter(tab.id)}
                className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${stageFilter === tab.id
                  ? "bg-white text-gray-900 shadow-xs font-semibold"
                  : "text-gray-600 hover:text-gray-900"
                  }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {loading ? (
        <Card className="border border-gray-200/80 bg-white p-12 text-center text-muted-foreground text-sm rounded-2xl">
          <Loader2 className="h-5 w-5 animate-spin mx-auto mb-2" />
          Loading active opportunities...
        </Card>
      ) : filteredJobs.length === 0 ? (
        <Card className="border-dashed border-gray-300 bg-white/80 p-12 text-center rounded-2xl">
          <div className="max-w-md mx-auto space-y-4">
            <div className="w-12 h-12 rounded-full bg-primary/10 text-primary flex items-center justify-center mx-auto">
              <Search className="h-6 w-6" />
            </div>
            <h3 className="font-semibold text-lg text-foreground">
              {jobs.length === 0
                ? isSearching
                  ? "Scraping in progress..."
                  : "No tailored resumes or outreach drafts yet"
                : "No roles in this stage"}
            </h3>
            <p className="text-sm text-muted-foreground">
              {jobs.length === 0
                ? "Select roles in Discovered Opportunities to tailor your resume and prepare outreach drafts."
                : "Switch tabs above or add more roles from Discovered Opportunities."}
            </p>
            <div className="pt-2">
              <Link href="/shortlist">
                <Button className="gap-2 font-medium">
                  Go to Discovered Opportunities <ArrowUpRight className="h-4 w-4" />
                </Button>
              </Link>
            </div>
          </div>
        </Card>
      ) : (
        <Card className="border border-gray-200/80 bg-white rounded-2xl shadow-xs overflow-hidden">
          {/* Desktop Header Row */}
          <div className="hidden md:grid md:grid-cols-[minmax(0,1fr)_72px_148px_minmax(240px,auto)] items-center gap-4 border-b border-gray-100 bg-gray-50/80 py-3 px-5 text-[11px] text-gray-500 font-semibold uppercase tracking-wider">
            <div>Opportunity</div>
            <div className="text-center">Match</div>
            <div>Status</div>
            <div className="text-right">Action</div>
          </div>

          <div className="divide-y divide-gray-100">
            {filteredJobs.map((job) => {
              const isBusy = busyJobIds.has(job.job_id);
              const isTerminal =
                job.state === "sent" ||
                job.state === "replied" ||
                job.state === "opted_out" ||
                job.state === "skipped";

              return (
                <div
                  key={job.job_id}
                  className="flex flex-col md:grid md:grid-cols-[minmax(0,1fr)_72px_148px_minmax(240px,auto)] md:items-center gap-3 md:gap-4 py-4 px-5 hover:bg-gray-50/70 transition-colors"
                >
                  {/* Opportunity Details */}
                  <div className="min-w-0">
                    <Link
                      href={`/job/${job.job_id}`}
                      className="font-semibold text-[15px] text-gray-900 hover:text-primary transition-colors block break-words"
                    >
                      {job.title || "Software Engineer"}
                    </Link>
                    <div className="text-xs text-gray-500 mt-0.5 flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-gray-700">{job.company || "Company"}</span>
                      {job.location && (
                        <>
                          <span>•</span>
                          <span>{job.location}</span>
                        </>
                      )}
                      {job.source && (
                        <>
                          <span>•</span>
                          <span>
                            {job.source.toLowerCase() === "remoteok"
                              ? "RemoteOK"
                              : job.source.charAt(0).toUpperCase() + job.source.slice(1)}
                          </span>
                        </>
                      )}
                    </div>
                    {(job.state === "tailor_failed" || job.state === "compose_blocked") && job.last_error && (
                      <div className="mt-1.5 text-xs text-red-700 bg-red-50 border border-red-100 rounded-lg px-2.5 py-1 break-words [overflow-wrap:anywhere]">
                        {formatErrorSummary(job.last_error)}
                      </div>
                    )}
                  </div>

                  {/* Match Score */}
                  <div className="md:text-center">
                    {job.match_score !== undefined && job.match_score !== null ? (
                      <span
                        className={`inline-flex items-center px-2.5 py-1 rounded-md text-xs font-mono font-semibold ${job.match_score >= 75
                          ? "bg-emerald-500/10 text-emerald-700 border border-emerald-500/20"
                          : job.match_score >= 50
                            ? "bg-amber-500/10 text-amber-700 border border-amber-500/20"
                            : "bg-gray-100 text-gray-600 border border-gray-200"
                          }`}
                      >
                        {job.match_score}%
                      </span>
                    ) : (
                      <span className="text-xs text-gray-400">—</span>
                    )}
                  </div>

                  {/* Status Pill */}
                  <div className="flex items-center">{renderStagePill(job.state)}</div>

                  {/* Actions + Always-Visible Remove Cross */}
                  <div className="flex items-center md:justify-end gap-2 shrink-0">
                    {(job.state === "shortlisted" || job.state === "tailor_failed") && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleRetryTailor(job)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-gray-200 bg-white text-xs font-medium text-gray-700 hover:bg-gray-50 hover:border-gray-300 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                      >
                        {isBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="h-3.5 w-3.5" />
                        )}
                        <span>{job.state === "tailor_failed" ? "Retry" : "Tailor"}</span>
                      </button>
                    )}

                    <Link
                      href={`/job/${job.job_id}`}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors shadow-xs whitespace-nowrap ${job.state === "sent" || isTerminal
                        ? "border border-gray-200 bg-white text-gray-800 hover:bg-gray-50"
                        : "bg-emerald-600 hover:bg-emerald-700 text-white"
                        }`}
                    >
                      <span>{getPrimaryActionLabel(job.state)}</span>
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </Link>

                    {!isTerminal ? (
                      <button
                        type="button"
                        title="Remove from Tailoring & Outreach"
                        aria-label="Remove job from Tailoring & Outreach"
                        disabled={isBusy}
                        onClick={() => handleRemoveFromQueue(job.job_id)}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-transparent text-gray-400 hover:text-red-600 hover:bg-red-50 hover:border-red-100 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    ) : (
                      <span className="inline-flex h-7 w-7 shrink-0" aria-hidden="true" />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}
    </div>
  );
}
