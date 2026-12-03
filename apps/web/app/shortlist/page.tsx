"use client";

import React, { useEffect, useRef, useState, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ListFilter, Sparkles, Wand2, ArrowUpRight, CheckSquare, Square, Loader2, FileText, CheckCircle2, AlertCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { usePipeline } from "@/context/PipelineContext";
import { getSafeJobUrl } from "@/lib/url-helper";

interface JobRow {
  job_id: string;
  title: string;
  company: string;
  source: string;
  url?: string | null;
  apply_url?: string | null;
  posted_date?: string | null;
  state: string;
  match_score?: number | null;
  top_matches?: string[];
  top_gaps?: string[];
}

export default function ShortlistPage() {
  const router = useRouter();
  const { isSearching, searchStatus, progressText } = usePipeline();
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const liveRefreshRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Resume status
  const [hasResume, setHasResume] = useState<boolean>(true);
  const [showResumeInput, setShowResumeInput] = useState<boolean>(false);
  const [resumeText, setResumeText] = useState<string>("");
  const [resumeSaving, setResumeSaving] = useState<boolean>(false);
  const [resumeError, setResumeError] = useState<string | null>(null);

  const fetchJobs = async () => {
    try {
      const res = await fetch("/api/pipeline/jobs");
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.jobs)) {
          setJobs(data.jobs);
          setLoading(false);
          return;
        }
      }
    } catch {}
    setLoading(false);
  };

  const checkProfile = useCallback(async () => {
    try {
      const res = await fetch("/api/pipeline/profile");
      if (res.ok) {
        const data = await res.json();
        setHasResume(Boolean(data.has_resume));
      }
    } catch {}
  }, []);

  // Initial load
  useEffect(() => {
    fetchJobs();
    checkProfile();
  }, [checkProfile]);

  const saveResume = async () => {
    if (!resumeText.trim() || resumeText.trim().length < 50) return;
    setResumeSaving(true);
    setResumeError(null);
    try {
      const res = await fetch("/api/pipeline/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resume_text: resumeText }),
      });
      if (res.ok) {
        setHasResume(true);
        setShowResumeInput(false);
        setActionStatus("Resume saved! Tailoring will now be personalized to your actual experience.");
      } else {
        const errData = await res.json().catch(() => null);
        setResumeError(errData?.error?.message || "Failed to save resume.");
      }
    } catch (err) {
      setResumeError((err as Error).message);
    } finally {
      setResumeSaving(false);
    }
  };

  // Auto-refresh every 3s while a search is running so newly scraped jobs appear live
  useEffect(() => {
    if (isSearching) {
      liveRefreshRef.current = setInterval(() => {
        fetchJobs();
      }, 3000);
    } else {
      if (liveRefreshRef.current) {
        clearInterval(liveRefreshRef.current);
        liveRefreshRef.current = null;
      }
      // One final refresh when search completes
      fetchJobs();
    }
    return () => {
      if (liveRefreshRef.current) {
        clearInterval(liveRefreshRef.current);
        liveRefreshRef.current = null;
      }
    };
  }, [isSearching]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    if (selectedIds.size === jobs.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(jobs.map((j) => j.job_id)));
    }
  };

  const handleTailorSelected = async () => {
    if (selectedIds.size === 0) return;

    if (!hasResume) {
      setShowResumeInput(true);
      setActionStatus("Please drop your resume below first so tailoring uses your actual experience.");
      return;
    }

    setActionStatus(`Starting tailoring for ${selectedIds.size} opportunities...`);

    for (const id of Array.from(selectedIds)) {
      try {
        await fetch(`/api/pipeline/jobs/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "shortlist" }),
        });
        const tailorRes = await fetch(`/api/pipeline/jobs/${id}/tailor`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ profile_id: "prof_default" }),
        });
        if (!tailorRes.ok) {
          const errData = await tailorRes.json().catch(() => null);
          console.warn(`[shortlist] Tailor error for ${id}:`, errData);
        }
      } catch (err) {
        console.error(`[shortlist] Failed to tailor job ${id}:`, err);
      }
    }

    setActionStatus("Tailoring runs initiated! Redirecting to Jobs workspace...");
    setTimeout(() => {
      router.push("/jobs");
    }, 1500);
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6 py-4 px-4 sm:px-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground flex items-center gap-2">
            <ListFilter className="h-6 w-6 text-primary" />
            Opportunity Shortlist
          </h1>
          <p className="text-muted-foreground text-sm">
            Opportunities pre-scored against your candidate profile. Select top matches to tailor.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {hasResume ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-emerald-700 bg-emerald-50 px-3 py-1.5 rounded-full border border-emerald-200">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
              Resume connected
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setShowResumeInput(!showResumeInput)}
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-white/80 pr-3 pl-2 text-[13.5px] font-medium text-foreground/80 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.08)] backdrop-blur transition-colors hover:text-foreground cursor-pointer"
            >
              <FileText className="h-4 w-4 text-[#c2410c]" />
              <span>Drop your resume</span>
            </button>
          )}

          <Button
            variant="default"
            disabled={selectedIds.size === 0}
            onClick={handleTailorSelected}
            className="gap-2 font-medium"
          >
            <Wand2 className="h-4 w-4" />
            Tailor Selected ({selectedIds.size})
          </Button>
        </div>
      </div>

      {/* Expandable resume input if user hasn't uploaded or wants to update */}
      {showResumeInput && (
        <div className="rounded-xl border border-gray-200 bg-white shadow-sm p-4 space-y-3 animate-in fade-in duration-150">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-[#c2410c]" />
              <span className="text-sm font-semibold text-gray-900">Your Resume</span>
              <span className="text-xs text-gray-500">(required for personalized tailoring)</span>
            </div>
            <button
              type="button"
              onClick={() => setShowResumeInput(false)}
              className="text-gray-400 hover:text-gray-600 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <p className="text-xs text-gray-500 leading-relaxed">
            Paste your resume text below. The AI rewrites bullets truthfully from your actual experience without fabricating claims.
          </p>

          <textarea
            className="w-full min-h-[140px] max-h-[300px] bg-gray-50 rounded-lg border border-gray-200 px-3 py-2 text-xs font-mono text-gray-800 placeholder-gray-400 focus:outline-none focus:border-gray-400 focus:ring-1 focus:ring-gray-300 resize-y"
            placeholder="Paste your full resume text here..."
            value={resumeText}
            onChange={(e) => setResumeText(e.target.value)}
          />

          <div className="flex items-center justify-between">
            <span className="text-xs text-gray-400">
              {resumeText.trim().length < 50 && resumeText.trim().length > 0 && "Minimum 50 characters required"}
            </span>
            <div className="flex items-center gap-2">
              {resumeSaving && <span className="text-xs text-gray-500 flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" /> Saving...</span>}
              <button
                type="button"
                disabled={resumeSaving || resumeText.trim().length < 50}
                onClick={saveResume}
                className="px-4 py-1.5 rounded-full bg-gray-900 text-white text-xs font-medium hover:bg-gray-800 transition-colors disabled:opacity-50 cursor-pointer"
              >
                Save &amp; Continue
              </button>
            </div>
          </div>

          {resumeError && (
            <div className="text-xs text-red-600 flex items-center gap-1 bg-red-50 rounded-lg px-3 py-2">
              <AlertCircle className="h-3 w-3 shrink-0" />
              {resumeError}
            </div>
          )}
        </div>
      )}

      {/* Live search banner while scraping is active */}
      {isSearching && (
        <div className="p-3.5 rounded-lg bg-blue-50 border border-blue-200 text-xs font-mono text-blue-700 flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin shrink-0" />
          <span>{progressText || searchStatus || "Scraping sources... Jobs will appear as each source completes."}</span>
        </div>
      )}

      {actionStatus && (
        <div className="p-3.5 rounded-lg bg-primary/10 border border-primary/30 text-xs font-mono text-primary flex items-center gap-2">
          <Sparkles className="h-4 w-4 animate-spin" />
          <span>{actionStatus}</span>
        </div>
      )}

      <Card className="border-border/60 bg-card/60 backdrop-blur overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm border-collapse">
            <thead>
              <tr className="border-b border-border/50 bg-secondary/30 text-xs text-muted-foreground font-semibold uppercase tracking-wider">
                <th className="p-4 w-12 text-center">
                  <button onClick={toggleAll} className="text-muted-foreground hover:text-foreground">
                    {selectedIds.size > 0 && selectedIds.size === jobs.length ? (
                      <CheckSquare className="h-4 w-4 text-primary" />
                    ) : (
                      <Square className="h-4 w-4" />
                    )}
                  </button>
                </th>
                <th className="p-4">Opportunity</th>
                <th className="p-4">Source</th>
                <th className="p-4">Posted</th>
                <th className="p-4">Match Score</th>
                <th className="p-4">Top Matches &amp; Gaps</th>
                <th className="p-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/40">
              {loading && jobs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-muted-foreground text-sm">
                    <Loader2 className="h-5 w-5 animate-spin mx-auto mb-2" />
                    Loading opportunities...
                  </td>
                </tr>
              ) : jobs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-muted-foreground text-sm">
                    {isSearching
                      ? "Scraping in progress — first jobs will appear here shortly..."
                      : "No opportunities yet. Run a search to discover jobs."}
                  </td>
                </tr>
              ) : (
                jobs.map((job) => {
                  const isSelected = selectedIds.has(job.job_id);
                  const score = job.match_score ?? 70;

                  return (
                    <tr
                      key={job.job_id}
                      className={`hover:bg-secondary/20 transition-colors ${
                        isSelected ? "bg-primary/5" : ""
                      }`}
                    >
                      <td className="p-4 text-center">
                        <button
                          onClick={() => toggleSelect(job.job_id)}
                          className="text-muted-foreground hover:text-foreground cursor-pointer"
                        >
                          {isSelected ? (
                            <CheckSquare className="h-4 w-4 text-primary" />
                          ) : (
                            <Square className="h-4 w-4" />
                          )}
                        </button>
                      </td>

                      <td className="p-4 font-medium text-foreground">
                        <Link
                          href={`/job/${job.job_id}`}
                          className="font-semibold text-base text-gray-900 hover:text-primary hover:underline transition-colors block"
                        >
                          {job.title}
                        </Link>
                        <div className="text-xs text-muted-foreground">{job.company}</div>
                      </td>

                      <td className="p-4">
                        <Badge variant="outline" className="capitalize text-xs font-mono">
                          {job.source}
                        </Badge>
                      </td>

                      <td className="p-4 text-xs font-mono text-muted-foreground">
                        {job.posted_date || "Recent"}
                      </td>

                      <td className="p-4">
                        <span
                          className={`inline-flex items-center px-2.5 py-1 rounded-md text-xs font-mono font-semibold ${
                            score >= 80
                              ? "bg-emerald-500/10 text-emerald-600 border border-emerald-500/20"
                              : score >= 60
                              ? "bg-amber-500/10 text-amber-600 border border-amber-500/20"
                              : "bg-gray-100 text-gray-600 border border-gray-200"
                          }`}
                        >
                          {score}%
                        </span>
                      </td>

                      <td className="p-4 space-y-1">
                        <div className="flex flex-wrap gap-1">
                          {job.top_matches && job.top_matches.length > 0 ? (
                            job.top_matches.map((m) => (
                              <span
                                key={m}
                                className="px-1.5 py-0.5 rounded text-[11px] bg-emerald-500/10 text-emerald-600 border border-emerald-500/20 font-medium"
                              >
                                +{m}
                              </span>
                            ))
                          ) : (
                            <span className="text-[11px] text-muted-foreground font-mono">No direct overlap</span>
                          )}
                          {job.top_gaps &&
                            job.top_gaps.map((g) => (
                              <span
                                key={g}
                                className="px-1.5 py-0.5 rounded text-[11px] bg-amber-500/10 text-amber-600 border border-amber-500/20 font-medium"
                              >
                                -{g}
                              </span>
                            ))}
                        </div>
                      </td>

                      <td className="p-4 text-right">
                        <Link
                          href={`/job/${job.job_id}`}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
                        >
                          Workspace <ArrowUpRight className="h-3.5 w-3.5" />
                        </Link>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
