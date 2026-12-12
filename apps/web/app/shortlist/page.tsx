"use client";

import React, { useEffect, useRef, useState, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ListFilter, SlidersHorizontal, ArrowUpRight, CheckSquare, Square, Lock, Loader2, FileText, CheckCircle2, AlertCircle, X, UploadCloud } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { usePipeline } from "@/context/PipelineContext";
import { getSafeJobUrl } from "@/lib/url-helper";

interface JobRow {
  job_id: string;
  search_id?: string | null;
  scraped_at?: string | null;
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
  explanation?: string;
}

function formatSourceName(source?: string | null): string {
  const s = (source || "").trim().toLowerCase();
  if (s === "remoteok") return "RemoteOK";
  if (s === "wellfound") return "Wellfound";
  if (s === "naukri") return "Naukri";
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "Startup Feed";
}

const NON_TAILORABLE_STATES = new Set([
  "tailoring",
  "approved",
  "drafted",
  "sent",
  "replied",
  "opted_out",
]);

function isTailorableState(state?: string): boolean {
  return !NON_TAILORABLE_STATES.has((state || "").toLowerCase());
}

function getNonTailorableHint(state?: string): string {
  switch (state) {
    case "sent":
    case "replied":
      return "Outreach already sent — open the role workspace to review.";
    case "drafted":
    case "approved":
      return "Draft already saved — open the role workspace to send or edit.";
    case "tailoring":
      return "Tailoring is currently in progress.";
    case "opted_out":
      return "Recipient opted out of outreach.";
    default:
      return "Open the role workspace to manage this opportunity.";
  }
}

function formatTailorError(msg: string): string {
  const match = msg.match(/Illegal transition from '([^']+)' to 'tailoring'/i);
  if (match) {
    return `Cannot start tailoring for a role in '${match[1].replace(/_/g, " ")}' state — open its workspace instead.`;
  }
  return msg;
}
function getRowStageBadge(state?: string): { label: string; className: string } | null {
  switch (state) {
    case "skipped":
      return { label: "Previously skipped", className: "bg-gray-100 text-gray-600 border-gray-200" };
    case "tailoring":
      return { label: "Tailoring", className: "bg-amber-50 text-amber-700 border-amber-200" };
    case "tailored":
      return { label: "Tailored", className: "bg-emerald-50 text-emerald-700 border-emerald-200" };
    case "review_complete":
      return { label: "Ready for Outreach", className: "bg-emerald-50 text-emerald-700 border-emerald-200" };
    case "composed":
      return { label: "Draft Ready", className: "bg-emerald-50 text-emerald-700 border-emerald-200" };
    case "drafted":
    case "approved":
      return { label: "Draft Saved", className: "bg-emerald-50 text-emerald-700 border-emerald-200" };
    case "sent":
    case "replied":
      return { label: "Sent", className: "bg-emerald-100/80 text-emerald-800 border-emerald-300" };
    case "opted_out":
      return { label: "Opted Out", className: "bg-red-50 text-red-700 border-red-200" };
    case "tailor_failed":
      return { label: "Retry Tailoring", className: "bg-red-50 text-red-700 border-red-200" };
    default:
      return null;
  }
}

export default function ShortlistPage() {
  const router = useRouter();
  const {
    isSearching,
    searchPhase,
    searchStatus,
    progressText,
    activeSearchId,
    activeSearchQuery,
    activeSearchJobIds,
    clearCompletedBadge,
    sessionResumeUploaded,
    setSessionResumeUploaded,
  } = usePipeline();
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [totalJobs, setTotalJobs] = useState<number>(0);
  const [hasMoreJobs, setHasMoreJobs] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [latestSearch, setLatestSearch] = useState<{ search_id: string; query: string } | null>(null);
  const [viewMode, setViewMode] = useState<"live" | "in_progress" | "sent" | "all">("live");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [isTailoring, setIsTailoring] = useState(false);
  const [actionStatus, setActionStatus] = useState<{ text: string; type: "success" | "error" | "info" } | null>(null);
  const liveRefreshRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isFetchingJobsRef = useRef<boolean>(false);
  const historyOffsetRef = useRef<number>(0);
  const wasSearchingRef = useRef<boolean>(false);

  // Resume status (persisted profile must also be confirmed in this browser session)
  const [serverHasResume, setServerHasResume] = useState<boolean>(false);
  const hasResume = serverHasResume && sessionResumeUploaded;
  const [candidateName, setCandidateName] = useState<string | null>(null);
  const [showResumeModal, setShowResumeModal] = useState<boolean>(false);
  const [uploadTab, setUploadTab] = useState<"file" | "paste">("file");
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [resumeText, setResumeText] = useState<string>("");
  const [resumeSaving, setResumeSaving] = useState<boolean>(false);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const fetchJobs = useCallback(async (offsetToAppend = 0) => {
    if (isFetchingJobsRef.current && offsetToAppend === 0) return;
    if (offsetToAppend === 0) {
      isFetchingJobsRef.current = true;
    } else {
      setLoadingMore(true);
    }
    try {
      const res = await fetch(`/api/pipeline/jobs?limit=500&offset=${offsetToAppend}`, { cache: "no-store" });
      if (res.status === 401) {
        router.push("/unlock");
        return;
      }
      if (res.status === 429) {
        setActionStatus({ text: "Rate limit reached while loading jobs — please wait a moment and try again.", type: "error" });
        return;
      }
      if (!res.ok) {
        setActionStatus({ text: `Could not load discovered roles (HTTP ${res.status}).`, type: "error" });
        return;
      }
      if (res.ok) {
        const data = await res.json();
        if (typeof data.has_resume === "boolean") {
          setServerHasResume(data.has_resume);
        }
        if (data.latest_search?.search_id) {
          setLatestSearch(data.latest_search);
        }
        const total = typeof data.total === "number" ? data.total : (Array.isArray(data.jobs) ? data.jobs.length : 0);
        setTotalJobs(total);
        setHasMoreJobs(Boolean(data.has_more));

        const rawJobs: JobRow[] = Array.isArray(data.jobs) ? data.jobs : [];
        historyOffsetRef.current = offsetToAppend + rawJobs.length;
        let nextJobs: JobRow[] = rawJobs;
        const liveSearchTarget = activeSearchId || data.latest_search?.search_id || null;
        if (offsetToAppend === 0 && data.has_more && liveSearchTarget) {
          try {
            const liveRes = await fetch(
              `/api/pipeline/jobs?search_id=${encodeURIComponent(liveSearchTarget)}&limit=500`,
              { cache: "no-store" }
            );
            if (liveRes.ok) {
              const liveData = await liveRes.json();
              if (Array.isArray(liveData.jobs) && liveData.jobs.length > 0) {
                const seen = new Set(nextJobs.map((j) => j.job_id));
                const extras = (liveData.jobs as JobRow[]).filter((j) => !seen.has(j.job_id));
                if (extras.length > 0) {
                  nextJobs = [...extras, ...nextJobs];
                }
              }
            }
          } catch {}
        }

        if (offsetToAppend > 0) {
          setJobs((prev) => {
            const seen = new Set(prev.map((j) => j.job_id));
            return [...prev, ...nextJobs.filter((j) => !seen.has(j.job_id))];
          });
        } else {
          setJobs(nextJobs);
        }
        setLoading(false);
        return;
      }
    } catch {}
    finally {
      if (offsetToAppend === 0) {
        isFetchingJobsRef.current = false;
      } else {
        setLoadingMore(false);
      }
    }
    setLoading(false);
  }, [activeSearchId, router]);

  const checkProfile = useCallback(async () => {
    try {
      const res = await fetch("/api/pipeline/profile");
      if (res.status === 401) {
        router.push("/unlock");
        return;
      }
      if (res.ok) {
        const data = await res.json();
        setServerHasResume(Boolean(data.has_resume));
        if (data.name && data.name !== "Candidate") {
          setCandidateName(data.name);
        } else {
          setCandidateName(null);
        }
      }
    } catch {}
  }, [router]);

  // Initial load & clear completed search badge
  useEffect(() => {
    clearCompletedBadge();
    fetchJobs();
    checkProfile();
  }, [clearCompletedBadge, fetchJobs, checkProfile]);

  const savePastedResume = async (textToSave: string) => {
    if (!textToSave.trim() || textToSave.trim().length < 50) {
      setResumeError("Please paste at least 50 characters of resume text so skills and projects can be extracted.");
      return;
    }
    setResumeSaving(true);
    setResumeError(null);
    try {
      const res = await fetch("/api/pipeline/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resume_text: textToSave }),
      });
      if (res.status === 401) {
        router.push("/unlock");
        return;
      }
      if (res.status === 413) {
        setResumeError("Resume text exceeds the 5 MB upload limit. Please shorten it and try again.");
        setShowResumeModal(true);
        return;
      }
      const data = await res.json().catch(() => null);
      if (res.ok && data) {
        setServerHasResume(true);
        setSessionResumeUploaded(true);
        if (data.name && data.name !== "Candidate") setCandidateName(data.name);
        setShowResumeModal(false);
        setActionStatus({ text: "Resume uploaded — Match Scores updated for your skills & projects!", type: "success" });
        setTimeout(() => setActionStatus(null), 4000);
        await fetchJobs();
      } else {
        setResumeError(data?.error?.message || "Failed to save resume.");
      }
    } catch (err) {
      setResumeError((err as Error).message);
    } finally {
      setResumeSaving(false);
    }
  };

  const MAX_RESUME_FILE_BYTES = 5 * 1024 * 1024;

  const processResumeFile = async (file: File) => {
    setResumeError(null);
    if (file.size > MAX_RESUME_FILE_BYTES) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
      setResumeError(
        `Resume file is too large (${sizeMb} MB). Maximum allowed size is 5 MB.`
      );
      setShowResumeModal(true);
      return;
    }

    const lowerName = file.name.toLowerCase();
    if (file.type === "text/plain" || lowerName.endsWith(".txt")) {
      const text = await file.text();
      setResumeText(text);
      await savePastedResume(text);
      return;
    }

    if (file.type === "application/pdf" || lowerName.endsWith(".pdf")) {
      setResumeSaving(true);
      try {
        const formData = new FormData();
        formData.append("file", file);
        const res = await fetch("/api/pipeline/profile", {
          method: "POST",
          body: formData,
        });
        if (res.status === 401) {
          router.push("/unlock");
          return;
        }
        if (res.status === 413) {
          setResumeError("Resume PDF exceeds the 5 MB server upload limit. Please compress or paste text.");
          setShowResumeModal(true);
          return;
        }
        const data = await res.json().catch(() => null);
        if (res.ok && data) {
          setResumeText(data.resume_text || data.resume_preview || "");
          setServerHasResume(true);
          setSessionResumeUploaded(true);
          if (data.name && data.name !== "Candidate") setCandidateName(data.name);
          setShowResumeModal(false);
          setActionStatus({ text: "Resume uploaded — Match Scores calculated from your actual resume!", type: "success" });
          setTimeout(() => setActionStatus(null), 4000);
          await fetchJobs();
        } else {
          setResumeError(data?.error?.message || "Could not extract text from PDF. Switch to Paste Text tab instead.");
          setShowResumeModal(true);
        }
      } catch (err) {
        setResumeError((err as Error).message || "Failed to upload PDF.");
        setShowResumeModal(true);
      } finally {
        setResumeSaving(false);
      }
      return;
    }

    setResumeError("Please upload a .pdf or .txt file, or paste your resume text.");
    setShowResumeModal(true);
  };

  const clearResume = async () => {
    setResumeSaving(true);
    setResumeError(null);
    try {
      const res = await fetch("/api/pipeline/profile", { method: "DELETE" });
      if (res.status === 401) {
        router.push("/unlock");
        return;
      }
      if (res.ok) {
        setServerHasResume(false);
        setSessionResumeUploaded(false);
        setCandidateName(null);
        setResumeText("");
        setShowResumeModal(false);
        setActionStatus({ text: "Resume cleared — upload a resume to calculate Match Scores.", type: "info" });
        setTimeout(() => setActionStatus(null), 4000);
        await fetchJobs();
      } else {
        const errData = await res.json().catch(() => null);
        setResumeError(errData?.error?.message || `Failed to clear resume (HTTP ${res.status}).`);
      }
    } catch (err) {
      setResumeError((err as Error).message);
    } finally {
      setResumeSaving(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await processResumeFile(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleDropFile = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) await processResumeFile(file);
  };

  const saveResume = async () => {
    await savePastedResume(resumeText);
  };

  // Auto-refresh every 3s while a search is running so newly scraped jobs appear live
  useEffect(() => {
    if (isSearching) {
      setViewMode("live");
      setSelectedIds(new Set());
      wasSearchingRef.current = true;
      liveRefreshRef.current = setInterval(() => {
        fetchJobs();
      }, 3000);
    } else {
      if (liveRefreshRef.current) {
        clearInterval(liveRefreshRef.current);
        liveRefreshRef.current = null;
      }
      if (wasSearchingRef.current) {
        wasSearchingRef.current = false;
        fetchJobs();
      }
    }
    return () => {
      if (liveRefreshRef.current) {
        clearInterval(liveRefreshRef.current);
        liveRefreshRef.current = null;
      }
    };
  }, [isSearching, fetchJobs]);

  const effectiveSearchId = activeSearchId || latestSearch?.search_id || null;
  const effectiveSearchQuery = activeSearchQuery || latestSearch?.query || null;

  const liveSearchJobs = React.useMemo(() => {
    if (!effectiveSearchId && activeSearchJobIds.length === 0) return [];
    const idSet = new Set(activeSearchJobIds);
    return jobs.filter(
      (j) =>
        (effectiveSearchId && j.search_id === effectiveSearchId) ||
        idSet.has(j.job_id)
    );
  }, [jobs, effectiveSearchId, activeSearchJobIds]);

  const inProgressJobs = React.useMemo(
    () =>
      jobs.filter(
        (j) => !["discovered", "matched", "skipped", "sent", "replied", "opted_out"].includes(j.state)
      ),
    [jobs]
  );

  const sentJobs = React.useMemo(
    () => jobs.filter((j) => ["sent", "replied"].includes(j.state)),
    [jobs]
  );

  // If user has never run a search and only history exists, fall back from "live" to "all"
  useEffect(() => {
    if (!loading && !isSearching && !effectiveSearchId && viewMode === "live" && liveSearchJobs.length === 0 && jobs.length > 0) {
      setViewMode("all");
    }
  }, [loading, isSearching, effectiveSearchId, viewMode, liveSearchJobs.length, jobs.length]);

  const displayedJobs = React.useMemo(() => {
    if (viewMode === "live") return liveSearchJobs;
    if (viewMode === "in_progress") return inProgressJobs;
    if (viewMode === "sent") return sentJobs;
    return jobs;
  }, [viewMode, liveSearchJobs, inProgressJobs, sentJobs, jobs]);

  const tailorableDisplayedIds = React.useMemo(
    () => displayedJobs.filter((j) => isTailorableState(j.state)).map((j) => j.job_id),
    [displayedJobs]
  );

  const toggleSelect = (job: JobRow) => {
    if (!isTailorableState(job.state)) {
      setActionStatus({ text: getNonTailorableHint(job.state), type: "info" });
      return;
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(job.job_id)) next.delete(job.job_id);
      else next.add(job.job_id);
      return next;
    });
  };

  const toggleAll = () => {
    if (selectedIds.size > 0 && selectedIds.size === tailorableDisplayedIds.length && tailorableDisplayedIds.length > 0) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(tailorableDisplayedIds));
    }
  };

  const handleTailorSelected = async () => {
    if (selectedIds.size === 0 || isTailoring) return;

    if (!hasResume) {
      setUploadTab("file");
      setResumeError(null);
      setShowResumeModal(true);
      setActionStatus({
        text: "Upload or paste your resume first to unlock personalized scoring & tailoring.",
        type: "info",
      });
      setTimeout(() => setActionStatus(null), 4000);
      return;
    }

    const jobsById = new Map(jobs.map((j) => [j.job_id, j]));
    const idsToTailor = Array.from(selectedIds).filter((id) => {
      const j = jobsById.get(id);
      return !j || isTailorableState(j.state);
    });

    if (idsToTailor.length === 0) {
      setActionStatus({
        text: "Selected roles have already been sent or drafted — open their workspace to view or send.",
        type: "info",
      });
      setSelectedIds(new Set());
      return;
    }

    setIsTailoring(true);
    setActionStatus({
      text: `Starting tailoring for ${idsToTailor.length} ${idsToTailor.length === 1 ? "opportunity" : "opportunities"}...`,
      type: "info",
    });

    let started = 0;
    let firstError: string | null = null;
    try {
      for (const id of idsToTailor) {
        try {
          const tailorRes = await fetch(`/api/pipeline/jobs/${id}/tailor`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ profile_id: "prof_default" }),
          });
          if (tailorRes.status === 401) {
            router.push("/unlock");
            return;
          }
          if (tailorRes.ok) {
            started++;
          } else {
            const errData = await tailorRes.json().catch(() => null);
            const msg = formatTailorError(errData?.error?.message || `HTTP ${tailorRes.status}`);
            if (!firstError) firstError = msg;
            console.warn(`[shortlist] Tailor error for ${id}:`, errData);
          }
        } catch (err) {
          if (!firstError) firstError = (err as Error).message;
          console.error(`[shortlist] Failed to tailor job ${id}:`, err);
        }
      }

      if (started === 0 && firstError) {
        setActionStatus({ text: `Could not start tailoring: ${firstError}`, type: "error" });
        return;
      }

      setActionStatus({
        text: firstError
          ? `Started tailoring for ${started}/${idsToTailor.length} roles (${firstError}). Redirecting...`
          : started === 1 && idsToTailor.length === 1
          ? "Tailoring started! Opening workspace..."
          : `Tailoring started for ${started} roles! Opening Tailoring & Outreach...`,
        type: "success",
      });
      const nextPath =
        started === 1 && idsToTailor.length === 1
          ? `/job/${idsToTailor[0]}?tab=resume`
          : "/jobs";
      setTimeout(() => {
        router.push(nextPath);
      }, 600);
    } finally {
      setIsTailoring(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6 py-4 px-4 sm:px-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground flex items-center gap-2">
            <ListFilter className="h-6 w-6 text-primary" />
            Discovered Opportunities
          </h1>
          <p className="text-muted-foreground text-sm">
            Roles found across startup feeds. Upload your resume to calculate Match Scores, then select roles for tailoring.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.txt,application/pdf,text/plain"
            className="hidden"
            onChange={handleFileUpload}
          />
          <button
            type="button"
            title={
              hasResume
                ? `${candidateName ? `Uploaded (${candidateName})` : "Resume uploaded"} — drop a new file or click to replace`
                : "Drop a PDF/TXT resume here or click to upload"
            }
            onClick={() => {
              setUploadTab("file");
              setResumeError(null);
              setShowResumeModal(true);
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDropFile}
            className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium transition-all whitespace-nowrap cursor-pointer ${
              isDragging
                ? "bg-orange-50/80 text-gray-900 ring-2 ring-[#c2410c] shadow-xs"
                : hasResume
                ? "border border-emerald-200 bg-emerald-50/80 text-emerald-800 hover:bg-emerald-100/70 hover:border-emerald-300 shadow-xs"
                : "bg-white text-gray-800 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.09)] hover:shadow-[inset_0_0_0_1px_rgba(0,0,0,0.2)]"
            }`}
          >
            {resumeSaving ? (
              <Loader2 className="h-3.5 w-3.5 text-[#c2410c] animate-spin shrink-0" />
            ) : isDragging ? (
              <UploadCloud className="h-4 w-4 text-[#c2410c] shrink-0" />
            ) : hasResume ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
            ) : (
              <FileText className="h-4 w-4 text-[#c2410c] shrink-0" />
            )}
            <span>
              {resumeSaving
                ? "Uploading..."
                : isDragging
                ? "Drop file here"
                : hasResume
                ? "Uploaded"
                : "Drop your resume"}
            </span>
          </button>

          <Button
            variant="default"
            disabled={selectedIds.size === 0 || isTailoring}
            onClick={handleTailorSelected}
            className="h-9 px-4 gap-2 font-medium whitespace-nowrap shrink-0"
          >
            {isTailoring ? (
              <Loader2 className="h-4 w-4 animate-spin shrink-0" />
            ) : (
              <SlidersHorizontal className="h-4 w-4 shrink-0" />
            )}
            <span>{isTailoring ? "Starting..." : `Tailor Selected (${selectedIds.size})`}</span>
          </Button>
        </div>
      </div>

      {/* Prompt banner when jobs exist but resume is not yet uploaded */}
      {!hasResume && !loading && (
        <div className="rounded-xl border border-slate-200 bg-slate-50/90 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-slate-800">
            <FileText className="h-4 w-4 text-primary shrink-0" />
            <span>
              <strong>Match Score pending:</strong> Upload a PDF/TXT or paste your resume to calculate Match Scores from your skills &amp; projects.
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setUploadTab("file");
              setResumeError(null);
              setShowResumeModal(true);
            }}
            className="shrink-0 px-3.5 py-1.5 rounded-full bg-gray-900 text-white text-xs font-medium hover:bg-gray-800 transition-colors cursor-pointer whitespace-nowrap"
          >
            Upload or Paste Resume
          </button>
        </div>
      )}

      {/* Centered Resume Upload Modal */}
      {showResumeModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-xs px-4 animate-in fade-in duration-150"
          onClick={() => setShowResumeModal(false)}
        >
          <div
            className="w-full max-w-lg rounded-2xl bg-white border border-gray-200 shadow-2xl p-6 text-left space-y-5"
            onClick={(e) => e.stopPropagation()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleDropFile}
          >
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-2.5">
                <div className="h-9 w-9 rounded-xl bg-orange-50 border border-orange-100 flex items-center justify-center">
                  <FileText className="h-4 w-4 text-[#c2410c]" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-gray-900">Upload your resume</h3>
                  <p className="text-xs text-gray-500">Match scores &amp; bullet tailoring are computed from your resume</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowResumeModal(false)}
                className="p-1 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 p-1 rounded-xl bg-gray-100 text-xs font-medium">
              <button
                type="button"
                onClick={() => setUploadTab("file")}
                className={`py-2 rounded-lg transition-all cursor-pointer ${
                  uploadTab === "file"
                    ? "bg-white text-gray-900 shadow-xs"
                    : "text-gray-500 hover:text-gray-800"
                }`}
              >
                Upload PDF / TXT
              </button>
              <button
                type="button"
                onClick={() => setUploadTab("paste")}
                className={`py-2 rounded-lg transition-all cursor-pointer ${
                  uploadTab === "paste"
                    ? "bg-white text-gray-900 shadow-xs"
                    : "text-gray-500 hover:text-gray-800"
                }`}
              >
                Paste Text
              </button>
            </div>

            {uploadTab === "file" ? (
              <div
                role="button"
                tabIndex={0}
                onClick={() => !resumeSaving && fileInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") fileInputRef.current?.click();
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDropFile}
                className={`group rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-all cursor-pointer ${
                  isDragging
                    ? "border-[#c2410c] bg-orange-50/70"
                    : "border-gray-200 hover:border-gray-400 hover:bg-gray-50/70"
                }`}
              >
                <div className="mx-auto mb-3 h-11 w-11 rounded-full bg-gray-100 group-hover:bg-white border border-gray-200 flex items-center justify-center transition-colors">
                  {resumeSaving ? (
                    <Loader2 className="h-5 w-5 text-[#c2410c] animate-spin" />
                  ) : (
                    <UploadCloud className="h-5 w-5 text-gray-700" />
                  )}
                </div>
                <div className="text-sm font-medium text-gray-900">
                  {resumeSaving
                    ? "Extracting resume & scoring roles..."
                    : isDragging
                    ? "Release to upload your resume"
                    : "Click to upload or drag & drop"}
                </div>
                <div className="mt-1 text-xs text-gray-500">
                  Supports PDF (.pdf) or plain text (.txt)
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <textarea
                  className="w-full min-h-[180px] max-h-[320px] bg-gray-50 rounded-xl border border-gray-200 px-3.5 py-3 text-xs font-sans text-gray-800 placeholder-gray-400 focus:outline-none focus:border-gray-400 focus:ring-1 focus:ring-gray-300 resize-y"
                  placeholder="Paste your resume content here (education, skills, projects, experience)..."
                  value={resumeText}
                  onChange={(e) => {
                    setResumeText(e.target.value);
                    setResumeError(null);
                  }}
                />
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-500">
                    {resumeText.trim().length > 0 && resumeText.trim().length < 50
                      ? "Minimum 50 characters required"
                      : `${resumeText.trim().length} characters`}
                  </span>
                  <button
                    type="button"
                    disabled={resumeSaving || resumeText.trim().length < 50}
                    onClick={saveResume}
                    className="px-5 py-2 rounded-full bg-gray-900 text-white text-xs font-medium hover:bg-gray-800 transition-colors disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
                  >
                    {resumeSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>Save &amp; Score Roles</span>
                  </button>
                </div>
              </div>
            )}

            {resumeError && (
              <div className="text-xs text-red-600 flex items-center gap-1.5 bg-red-50 border border-red-100 rounded-xl px-3.5 py-2.5">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>{resumeError}</span>
              </div>
            )}

            {hasResume && (
              <div className="flex items-center justify-between pt-2 border-t border-gray-100 text-xs text-gray-500">
                <span>
                  Current status: <strong className="text-emerald-700">Uploaded</strong>
                  {candidateName ? ` (${candidateName})` : ""}
                </span>
                <button
                  type="button"
                  disabled={resumeSaving}
                  onClick={clearResume}
                  className="text-red-600 hover:underline font-medium cursor-pointer"
                >
                  Remove resume
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {actionStatus && (
        <div
          role={actionStatus.type === "error" ? "alert" : "status"}
          className={`p-3.5 rounded-xl border text-xs font-sans font-medium flex items-center justify-between gap-3 ${
            actionStatus.type === "error"
              ? "bg-red-50 border-red-200 text-red-700"
              : actionStatus.type === "info"
              ? "bg-slate-50 border-slate-200 text-slate-800"
              : "bg-emerald-50 border-emerald-200 text-emerald-800"
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {actionStatus.type === "error" ? (
              <AlertCircle className="h-4 w-4 shrink-0 text-red-600" />
            ) : actionStatus.type === "info" ? (
              /starting|uploading|calculating|scanning|\.\.\./i.test(actionStatus.text) ? (
                <Loader2 className="h-4 w-4 shrink-0 text-primary animate-spin" />
              ) : (
                <FileText className="h-4 w-4 shrink-0 text-slate-600" />
              )
            ) : (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            )}
            <span>{actionStatus.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionStatus(null)}
            className="opacity-70 hover:opacity-100 cursor-pointer shrink-0"
            aria-label="Dismiss status"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* View Mode Filter Bar: separates Live Search Results from Past History */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center gap-1.5 bg-secondary/40 p-1 rounded-xl border border-border/50">
          <button
            type="button"
            onClick={() => {
              setViewMode("live");
              setSelectedIds(new Set());
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              viewMode === "live"
                ? "bg-white text-gray-900 shadow-xs font-semibold"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            Live Search ({liveSearchJobs.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setViewMode("in_progress");
              setSelectedIds(new Set());
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              viewMode === "in_progress"
                ? "bg-white text-gray-900 shadow-xs font-semibold"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            In Progress ({inProgressJobs.length})
          </button>
          {sentJobs.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setViewMode("sent");
                setSelectedIds(new Set());
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                viewMode === "sent"
                  ? "bg-white text-gray-900 shadow-xs font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Sent ({sentJobs.length})
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setViewMode("all");
              setSelectedIds(new Set());
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              viewMode === "all"
                ? "bg-white text-gray-900 shadow-xs font-semibold"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            All History ({totalJobs > jobs.length ? `${jobs.length}/${totalJobs}` : jobs.length})
          </button>
        </div>

        <div className="flex items-center gap-2.5">
          {isSearching ? (
            <div className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50/80 px-3 py-1 text-xs font-sans text-emerald-900">
              <span className="h-2 w-2 rounded-full bg-[#25D366] animate-pulse shrink-0" />
              <span className="truncate max-w-sm">
                {progressText || searchStatus || "Fetching live roles..."}
              </span>
            </div>
          ) : viewMode === "live" && searchPhase === "completed" ? (
            <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-sans font-medium text-emerald-800">
              <CheckCircle2 className="h-3.5 w-3.5 text-[#25D366] shrink-0" />
              <span>
                Search complete
                {effectiveSearchQuery ? ` · “${effectiveSearchQuery}”` : ""}
              </span>
            </div>
          ) : viewMode === "live" && effectiveSearchQuery ? (
            <div className="text-xs text-muted-foreground font-sans truncate max-w-md">
              Results for <span className="text-foreground font-medium">&ldquo;{effectiveSearchQuery}&rdquo;</span>
            </div>
          ) : null}
        </div>
      </div>

      <Card className="border-gray-200/80 bg-white rounded-2xl shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm border-collapse">
            <thead>
              <tr className="border-b border-border/50 bg-secondary/30 text-xs text-muted-foreground font-semibold uppercase tracking-wider">
                <th className="p-4 w-12 text-center">
                  <button
                    type="button"
                    disabled={tailorableDisplayedIds.length === 0}
                    onClick={toggleAll}
                    title={tailorableDisplayedIds.length === 0 ? "No tailorable roles in this view" : "Select all tailorable roles"}
                    className="text-muted-foreground hover:text-foreground disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                  >
                    {selectedIds.size > 0 && selectedIds.size === tailorableDisplayedIds.length ? (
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
                <th className="p-4 text-right">Listing</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/40">
              {loading && displayedJobs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-muted-foreground text-sm">
                    <Loader2 className="h-5 w-5 animate-spin mx-auto mb-2" />
                    Loading opportunities...
                  </td>
                </tr>
              ) : displayedJobs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-muted-foreground text-sm space-y-2">
                    <div>
                      {isSearching
                        ? "Fetching live results — roles will appear here momentarily."
                        : viewMode === "live"
                        ? "No live jobs found for this search yet. Try broadening your query or switch to All History."
                        : viewMode === "in_progress"
                        ? "No active in-progress roles right now."
                        : viewMode === "sent"
                        ? "No sent outreach yet."
                        : "No opportunities yet. Run a search to discover jobs."}
                    </div>
                    {!isSearching && viewMode === "live" && jobs.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setViewMode("all")}
                        className="text-xs font-medium text-primary hover:underline cursor-pointer"
                      >
                        View All History ({jobs.length} past roles) →
                      </button>
                    )}
                  </td>
                </tr>
              ) : (
                displayedJobs.map((job) => {
                  const tailorable = isTailorableState(job.state);
                  const isSelected = tailorable && selectedIds.has(job.job_id);
                  const score = hasResume ? job.match_score : null;
                  const stageBadge = getRowStageBadge(job.state);
                  const hasWorkspaceProgress = !["discovered", "matched", "skipped"].includes(job.state);

                  return (
                    <tr
                      key={job.job_id}
                      className={`hover:bg-gray-50/70 transition-colors ${
                        isSelected ? "bg-emerald-50/40" : ""
                      }`}
                    >
                      <td className="p-4 text-center">
                        {tailorable ? (
                          <button
                            type="button"
                            onClick={() => toggleSelect(job)}
                            aria-label={`Select ${job.title}`}
                            className="text-muted-foreground hover:text-foreground cursor-pointer"
                          >
                            {isSelected ? (
                              <CheckSquare className="h-4 w-4 text-primary" />
                            ) : (
                              <Square className="h-4 w-4" />
                            )}
                          </button>
                        ) : (
                          <span
                            title={getNonTailorableHint(job.state)}
                            className="inline-flex items-center justify-center text-gray-300 cursor-not-allowed"
                          >
                            <Lock className="h-3.5 w-3.5" />
                          </span>
                        )}
                      </td>

                      <td className="p-4 font-medium text-foreground">
                        {hasWorkspaceProgress ? (
                          <Link
                            href={`/job/${job.job_id}`}
                            className="text-left font-semibold text-[15px] text-gray-900 hover:text-primary transition-colors block"
                          >
                            {job.title}
                          </Link>
                        ) : (
                          <button
                            type="button"
                            onClick={() => toggleSelect(job)}
                            className="text-left font-semibold text-[15px] text-gray-900 hover:text-primary transition-colors block cursor-pointer"
                          >
                            {job.title}
                          </button>
                        )}
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span>{job.company}</span>
                          {stageBadge && (
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border ${stageBadge.className}`}
                            >
                              {stageBadge.label}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="p-4">
                        <Badge variant="outline" className="text-xs font-sans font-medium rounded-full px-2.5 py-0.5 bg-gray-50/70">
                          {formatSourceName(job.source)}
                        </Badge>
                      </td>

                      <td className="p-4 text-xs font-sans text-gray-500 min-w-[115px] leading-snug">
                        {job.posted_date || "Recent"}
                      </td>

                      <td className="p-4">
                        {score === null || score === undefined ? (
                          <button
                            type="button"
                            onClick={() => {
                              setUploadTab("file");
                              setResumeError(null);
                              setShowResumeModal(true);
                            }}
                            className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-sans font-medium text-gray-600 bg-gray-100 hover:bg-gray-200 border border-gray-200 cursor-pointer whitespace-nowrap"
                          >
                            Add resume
                          </button>
                        ) : (
                          <span
                            title={job.explanation || ""}
                            className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-sans font-semibold tabular-nums ${
                              score >= 75
                                ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                : score >= 50
                                ? "bg-amber-50 text-amber-700 border border-amber-200"
                                : "bg-gray-100 text-gray-600 border border-gray-200"
                            }`}
                          >
                            {score}%
                          </span>
                        )}
                      </td>

                      <td className="p-4 space-y-1">
                        <div className="flex flex-wrap gap-1">
                          {score === null || score === undefined ? (
                            <span className="text-[11px] text-gray-400 font-sans">
                              Awaiting resume
                            </span>
                          ) : job.top_matches && job.top_matches.length > 0 ? (
                            job.top_matches.map((m) => (
                              <span
                                key={m}
                                className="px-2 py-0.5 rounded-md text-[11px] bg-emerald-50 text-emerald-700 border border-emerald-200/80 font-medium"
                              >
                                +{m}
                              </span>
                            ))
                          ) : (
                            <span className="text-[11px] text-gray-400 font-sans">No direct skill overlap</span>
                          )}
                          {score !== null &&
                            score !== undefined &&
                            job.top_gaps &&
                            job.top_gaps.map((g) => (
                              <span
                                key={g}
                                className="px-2 py-0.5 rounded-md text-[11px] bg-slate-100 text-slate-700 border border-slate-200/80 font-medium"
                              >
                                -{g}
                              </span>
                            ))}
                        </div>
                      </td>

                      <td className="p-4 text-right">
                        <div className="inline-flex items-center justify-end gap-3">
                          {hasWorkspaceProgress && (
                            <Link
                              href={`/job/${job.job_id}`}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:text-emerald-800 hover:underline whitespace-nowrap"
                            >
                              Workspace <ArrowUpRight className="h-3.5 w-3.5" />
                            </Link>
                          )}
                          {getSafeJobUrl(job) ? (
                            <a
                              href={getSafeJobUrl(job)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs font-medium text-gray-600 hover:text-primary hover:underline whitespace-nowrap"
                            >
                              View Post <ArrowUpRight className="h-3.5 w-3.5" />
                            </a>
                          ) : !hasWorkspaceProgress ? (
                            <span className="text-xs text-gray-400 font-sans">—</span>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        {viewMode === "all" && hasMoreJobs && (
          <div className="border-t border-gray-100 px-4 py-3 flex items-center justify-between bg-gray-50/40">
            <span className="text-xs text-muted-foreground font-sans">
              Showing {jobs.length} of {totalJobs} historical roles
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loadingMore}
              onClick={() => fetchJobs(historyOffsetRef.current)}
              className="text-xs h-8"
            >
              {loadingMore ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                  Loading...
                </>
              ) : (
                "Load more history"
              )}
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}
