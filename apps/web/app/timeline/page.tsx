"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Search,
  ArrowUpRight,
  RefreshCw,
  Download,
  Loader2,
  ChevronDown,
  ChevronUp,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Clock,
  FileText,
  Mail,
  Send,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { usePipeline } from "@/context/PipelineContext";

interface TimelineEvent {
  event_id: string;
  ts: string;
  job_id?: string;
  job_title?: string;
  job_company?: string;
  job_location?: string;
  service: string;
  type: string;
  actor: string;
  payload: Record<string, unknown>;
  error?: unknown;
}

interface JobJourney {
  job_id: string;
  title: string;
  company: string;
  location: string;
  source: string;
  state: string;
  match_score: number | null;
  updated_at: string | null;
}

interface GroupedEntry {
  id: string;
  category: "search" | "resume" | "composed" | "email" | "cleanup";
  label: string;
  detail: string;
  ts: string;
  items: TimelineEvent[];
  chips?: Array<{ name: string; count: number; ok: boolean }>;
}

interface DayBucket {
  dateKey: string;
  dateLabel: string;
  entries: GroupedEntry[];
}

function cleanDisplayText(val?: string | null): string {
  return (val || "").replace(/\\([|_*-])/g, "$1").trim();
}

function formatRoleLabel(evt: TimelineEvent): string {
  const title = cleanDisplayText(
    evt.job_title || (typeof evt.payload?.title === "string" ? evt.payload.title : undefined)
  );
  const company = cleanDisplayText(
    evt.job_company || (typeof evt.payload?.company === "string" ? evt.payload.company : undefined)
  );
  if (title && company) return `${title} at ${company}`;
  if (title) return title;
  return "Role";
}

function describeEvent(evt: TimelineEvent): {
  category: GroupedEntry["category"];
  label: string;
  detail: string;
  chips?: GroupedEntry["chips"];
} {
  const p = evt.payload || {};
  const t = evt.type || "";
  const role = formatRoleLabel(evt);

  if (t === "search.completed") {
    const query = p.query ? `"${p.query}"` : "job search";
    const total = typeof p.total_jobs === "number" ? p.total_jobs : 0;
    const chips: GroupedEntry["chips"] = [];
    if (p.source_status && typeof p.source_status === "object") {
      for (const [name, info] of Object.entries(
        p.source_status as Record<string, { count?: unknown; status?: unknown }>
      )) {
        chips.push({
          name: name === "remoteok" ? "RemoteOK" : name.charAt(0).toUpperCase() + name.slice(1),
          count: typeof info?.count === "number" ? info.count : 0,
          ok: info?.status === "ok",
        });
      }
    }
    return {
      category: "search",
      label: `Searched ${query}`,
      detail: `${total} job${total === 1 ? "" : "s"} found`,
      chips,
    };
  }
  if (t === "job.discovered") {
    return {
      category: "search",
      label: `Found ${role}`,
      detail: [evt.job_location || p.location, p.source].filter(Boolean).join(" • "),
    };
  }
  if (t === "job.matched") {
    return {
      category: "resume",
      label: `Scored fit for ${role}`,
      detail: p.match_score !== undefined ? `${p.match_score}% match` : "Evaluated against resume",
    };
  }
  if (t === "tailor.started") {
    return { category: "resume", label: `Started tailoring for ${role}`, detail: "Customizing bullet points" };
  }
  if (t === "tailor.completed") {
    const hasScores = p.original_score !== undefined && p.tailored_score !== undefined;
    return {
      category: "resume",
      label: `Tailored resume for ${role}`,
      detail: hasScores ? `Match ${p.original_score}% → ${p.tailored_score}%` : "Ready to review",
    };
  }
  if (t === "tailor.review_completed") {
    return { category: "resume", label: `Approved resume for ${role}`, detail: "PDF ready & email unlocked" };
  }
  if (t === "email.composed") {
    return {
      category: "composed",
      label: `Composed email for ${role}`,
      detail: p.recipient_email ? `To ${p.recipient_email}` : "Ready to approve",
    };
  }
  if (t === "email.drafted" || t === "email.sent") {
    return {
      category: "email",
      label: `${t === "email.sent" ? "Sent email" : "Saved Gmail draft"} for ${role}`,
      detail: typeof p.recipient_email === "string" && p.recipient_email ? p.recipient_email : "Completed",
    };
  }
  if (t === "email.skipped") {
    return { category: "cleanup", label: `Removed ${role}`, detail: "Cleared from queue" };
  }
  if (t === "email.validation_failed") {
    return { category: "composed", label: `Email paused for ${role}`, detail: "Needs quick verification" };
  }
  return { category: "resume", label: `Updated ${role}`, detail: "Status updated" };
}

function buildDayBuckets(events: TimelineEvent[]): DayBucket[] {
  const clean = events.filter((e) => !e.job_id?.startsWith("job_test_"));
  const grouped: GroupedEntry[] = [];

  for (const evt of clean) {
    const info = describeEvent(evt);
    const prev = grouped[grouped.length - 1];
    const groupable = evt.type === "email.skipped" || evt.type === "job.discovered" || evt.type === "job.matched";
    const sameDay =
      prev && new Date(prev.ts).toDateString() === new Date(evt.ts).toDateString();
    const closeInTime =
      prev && Math.abs(new Date(prev.ts).getTime() - new Date(evt.ts).getTime()) < 15 * 60 * 1000;

    if (prev && groupable && prev.items[0].type === evt.type && sameDay && closeInTime) {
      prev.items.push(evt);
      const count = prev.items.length;
      if (evt.type === "email.skipped") {
        prev.label = `Removed ${count} roles from queue`;
        prev.detail = "Cleaned up inactive items";
      } else if (evt.type === "job.discovered") {
        prev.label = `Discovered ${count} matching jobs`;
        prev.detail = "Added to Discovered list";
      } else {
        prev.label = `Scored ${count} jobs against resume`;
        prev.detail = "Calculated fit & skill gaps";
      }
      continue;
    }

    grouped.push({
      id: evt.event_id,
      category: info.category,
      label: info.label,
      detail: info.detail,
      ts: evt.ts,
      items: [evt],
      chips: info.chips,
    });
  }

  const bucketsMap = new Map<string, DayBucket>();
  const todayStr = new Date().toDateString();
  const yesterdayStr = new Date(Date.now() - 86400000).toDateString();

  for (const entry of grouped) {
    const d = new Date(entry.ts);
    const key = d.toDateString();
    let dateLabel = d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
    if (key === todayStr) dateLabel = `Today — ${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
    else if (key === yesterdayStr) dateLabel = `Yesterday — ${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;

    if (!bucketsMap.has(key)) {
      bucketsMap.set(key, { dateKey: key, dateLabel, entries: [] });
    }
    bucketsMap.get(key)!.entries.push(entry);
  }

  return Array.from(bucketsMap.values());
}

export default function TimelinePage() {
  const router = useRouter();
  const { isSearching, progressText, searchStatus } = usePipeline();
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [journeys, setJourneys] = useState<JobJourney[]>([]);
  const [feedFilter, setFeedFilter] = useState<"all" | "search" | "resume" | "composed" | "email" | "all_emails">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const liveRefreshRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const fetchTimeline = async () => {
    try {
      const res = await fetch("/api/pipeline/timeline?limit=150", { cache: "no-store" });
      if (res.status === 401) {
        router.push("/unlock");
        return;
      }
      if (res.status === 429) {
        setErrorBanner("Rate limit reached while refreshing timeline. Please wait a moment.");
        return;
      }
      if (res.ok) {
        const data = await res.json();
        setEvents(data.events || []);
        setJourneys(data.journeys || []);
      }
    } catch {
      // Safe catch
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchTimeline();
  }, []);

  useEffect(() => {
    if (isSearching) {
      liveRefreshRef.current = setInterval(fetchTimeline, 5000);
    } else if (liveRefreshRef.current) {
      clearInterval(liveRefreshRef.current);
      liveRefreshRef.current = null;
    }
    return () => {
      if (liveRefreshRef.current) clearInterval(liveRefreshRef.current);
    };
  }, [isSearching]); // eslint-disable-line react-hooks/exhaustive-deps

  const activeJourneys = journeys.filter((j) => j.state !== "skipped");

  const searchesRunCount = events.filter((e) => e.type === "search.completed").length;
  const resumesTailoredCount = Math.max(
    activeJourneys.filter((j) =>
      ["tailored", "review_complete", "composed", "compose_blocked", "approved", "drafted", "sent", "replied"].includes(
        j.state
      )
    ).length,
    new Set(events.filter((e) => e.type === "tailor.completed" && e.job_id).map((e) => e.job_id)).size
  );
  const emailsDraftedCount = Math.max(
    activeJourneys.filter((j) => ["composed", "approved", "drafted", "sent", "replied"].includes(j.state)).length,
    new Set(
      events
        .filter((e) => (e.type === "email.composed" || e.type === "email.drafted") && e.job_id)
        .map((e) => e.job_id)
    ).size
  );
  const emailsSentCount = Math.max(
    activeJourneys.filter((j) => j.state === "sent" || j.state === "replied").length,
    events.filter((e) => e.type === "email.sent").length
  );

  const qLower = searchQuery.trim().toLowerCase();

  const dayBuckets = buildDayBuckets(events)
    .map((bucket) => ({
      ...bucket,
      entries: bucket.entries.filter((entry) => {
        if (feedFilter === "all_emails") {
          if (entry.category !== "composed" && entry.category !== "email") return false;
        } else if (feedFilter !== "all" && entry.category !== feedFilter) {
          return false;
        }
        if (!qLower) return true;
        const text = `${entry.label} ${entry.detail} ${entry.items.map(formatRoleLabel).join(" ")}`.toLowerCase();
        return text.includes(qLower);
      }),
    }))
    .filter((b) => b.entries.length > 0);

  const toggleGroup = (id: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleDeleteEvents = async (groupId: string, eventIds: string[]) => {
    setDeletingId(groupId);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/pipeline/timeline", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event_ids: eventIds }),
      });
      if (res.status === 401) {
        router.push("/unlock");
        return;
      }
      if (res.ok) {
        const idSet = new Set(eventIds);
        setEvents((prev) => prev.filter((e) => !idSet.has(e.event_id)));
      } else {
        const err = await res.json().catch(() => null);
        if (res.status === 409) {
          setErrorBanner(
            err?.error?.message ||
              "Audit timeline events are immutable and cannot be deleted."
          );
        } else if (res.status === 429) {
          setErrorBanner("Too many delete requests. Please wait a moment and try again.");
        } else {
          setErrorBanner(err?.error?.message || `Could not delete event (HTTP ${res.status}).`);
        }
      }
    } catch (err) {
      setErrorBanner((err as Error).message || "Failed to delete timeline event.");
    } finally {
      setDeletingId(null);
    }
  };

  const handleExportCsv = async () => {
    setExportingCsv(true);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/pipeline/export.csv", { cache: "no-store" });
      if (res.status === 401) {
        router.push("/unlock");
        return;
      }
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        setErrorBanner(
          res.status === 429
            ? "Rate limit reached while exporting CSV. Please wait a moment."
            : err?.error?.message || `Failed to export CSV (HTTP ${res.status}).`
        );
        return;
      }
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "pipeline-export.csv";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setErrorBanner((err as Error).message || "Failed to download CSV export.");
    } finally {
      setExportingCsv(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6 py-4 px-4 sm:px-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
            Recent Activity
          </h1>
          <p className="text-muted-foreground text-sm">
            Chronological log of your job searches, tailored resumes, and sent outreach.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setErrorBanner(null);
              setLoading(true);
              fetchTimeline();
            }}
            disabled={loading}
            className="gap-1.5 text-xs rounded-full"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </Button>
          <Button
            variant="default"
            size="sm"
            disabled={exportingCsv}
            onClick={handleExportCsv}
            className="gap-1.5 text-xs font-semibold rounded-full"
          >
            {exportingCsv ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            Export CSV
          </Button>
        </div>
      </div>

      {errorBanner && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50/80 px-4 py-3 flex items-center justify-between gap-3 text-xs text-red-800"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 text-red-600 shrink-0" />
            <span>{errorBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="text-red-500 hover:text-red-800 font-medium cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Clean Minimal Summary Strip — accurate counts, 3 distinct category accents */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => setFeedFilter(feedFilter === "search" ? "all" : "search")}
          className={`text-left rounded-2xl border p-4 transition-all cursor-pointer ${
            feedFilter === "search"
              ? "border-sky-600 bg-sky-600 text-white shadow-xs"
              : "border-sky-200/80 bg-sky-50/40 hover:border-sky-300"
          }`}
        >
          <div className={`text-xs font-medium ${feedFilter === "search" ? "text-sky-100" : "text-sky-800"}`}>
            Searches Run
          </div>
          <div className={`mt-1 text-2xl font-bold tracking-tight ${feedFilter === "search" ? "text-white" : "text-sky-700"}`}>
            {searchesRunCount}
          </div>
        </button>

        <button
          type="button"
          onClick={() => setFeedFilter(feedFilter === "resume" ? "all" : "resume")}
          className={`text-left rounded-2xl border p-4 transition-all cursor-pointer ${
            feedFilter === "resume"
              ? "border-amber-600 bg-amber-600 text-white shadow-xs"
              : "border-amber-200/80 bg-amber-50/45 hover:border-amber-300"
          }`}
        >
          <div className={`text-xs font-medium ${feedFilter === "resume" ? "text-amber-100" : "text-amber-800"}`}>
            Resumes Tailored
          </div>
          <div className={`mt-1 text-2xl font-bold tracking-tight ${feedFilter === "resume" ? "text-white" : "text-amber-700"}`}>
            {resumesTailoredCount}
          </div>
        </button>

        <button
          type="button"
          onClick={() => setFeedFilter(feedFilter === "composed" ? "all" : "composed")}
          className={`text-left rounded-2xl border p-4 transition-all cursor-pointer ${
            feedFilter === "composed"
              ? "border-emerald-500 bg-emerald-500 text-white shadow-xs"
              : "border-emerald-200 bg-emerald-50/60 hover:border-emerald-300"
          }`}
        >
          <div className={`text-xs font-medium ${feedFilter === "composed" ? "text-emerald-50" : "text-emerald-700"}`}>
            Emails Composed
          </div>
          <div className={`mt-1 text-2xl font-bold tracking-tight ${feedFilter === "composed" ? "text-white" : "text-emerald-600"}`}>
            {emailsDraftedCount}
          </div>
        </button>

        <button
          type="button"
          onClick={() => setFeedFilter(feedFilter === "email" ? "all" : "email")}
          className={`text-left rounded-2xl border p-4 transition-all cursor-pointer ${
            feedFilter === "email"
              ? "border-emerald-900 bg-emerald-900 text-white shadow-xs"
              : "border-emerald-700/35 bg-emerald-900/[0.06] hover:border-emerald-700/60"
          }`}
        >
          <div className={`text-xs font-medium ${feedFilter === "email" ? "text-emerald-100" : "text-emerald-900"}`}>
            Outreach Sent
          </div>
          <div className={`mt-1 text-2xl font-bold tracking-tight ${feedFilter === "email" ? "text-white" : "text-emerald-900"}`}>
            {emailsSentCount}
          </div>
        </button>
      </div>

      {/* Main Recent Activity Timeline Card */}
      {loading ? (
        <Card className="border border-gray-200/80 bg-white p-12 text-center text-gray-500 text-sm rounded-2xl">
          <Loader2 className="h-5 w-5 animate-spin mx-auto mb-2" />
          Loading activity...
        </Card>
      ) : (
        <Card className="border border-gray-200/80 bg-white rounded-2xl shadow-xs overflow-hidden">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-3.5 border-b border-gray-100 bg-gray-50/70">
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "search", label: "Job Searches" },
                  { id: "resume", label: "Resumes" },
                  { id: "composed", label: "Composed" },
                  { id: "email", label: "Outreach" },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFeedFilter(f.id)}
                  className={`px-3 py-1 rounded-full border transition-colors cursor-pointer ${
                    feedFilter === f.id
                      ? "bg-gray-900 text-white border-gray-900"
                      : "bg-white text-gray-600 border-gray-200 hover:text-gray-900"
                  }`}
                >
                  {f.label}
                </button>
              ))}
              {isSearching && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-emerald-200 bg-emerald-50 text-[11px] font-medium text-emerald-800 ml-1">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#25D366] animate-pulse shrink-0" />
                  <span>{progressText || searchStatus || "Scanning live feeds"}</span>
                </span>
              )}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="h-3.5 w-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by role, company, or search..."
                className="h-8 pl-8 text-xs rounded-full bg-white"
              />
            </div>
          </div>

          {dayBuckets.length === 0 ? (
            <div className="p-12 text-center text-sm text-gray-500">No recent activity matches this filter.</div>
          ) : (
            <div className="p-5 sm:p-6 space-y-8">
              {dayBuckets.map((bucket) => (
                <div key={bucket.dateKey} className="space-y-3">
                  <div className="text-xs font-semibold uppercase tracking-wider text-gray-500 flex items-center gap-2">
                    <Clock className="h-3.5 w-3.5" />
                    <span>{bucket.dateLabel}</span>
                  </div>

                  <div className="space-y-2.5">
                    {bucket.entries.map((entry) => {
                      const isExpanded = expandedGroups.has(entry.id);
                      const isMulti = entry.items.length > 1;
                      const singleJobId = !isMulti ? entry.items[0]?.job_id : undefined;

                      const categoryTheme =
                        entry.category === "search"
                          ? {
                              icon: Search,
                              iconBox: "bg-sky-50 text-sky-600 border-sky-200",
                              pill: "bg-sky-50 text-sky-700 border-sky-200",
                              tag: "Search",
                              openLink: "text-sky-700",
                            }
                          : entry.category === "composed"
                          ? {
                              icon: Mail,
                              iconBox: "bg-emerald-50 text-emerald-600 border-emerald-200",
                              pill: "bg-emerald-50 text-emerald-700 border-emerald-200",
                              tag: "Composed",
                              openLink: "text-emerald-600",
                            }
                          : entry.category === "email"
                          ? {
                              icon: Send,
                              iconBox: "bg-emerald-900 text-white border-emerald-900",
                              pill: "bg-emerald-900 text-white border-emerald-900",
                              tag: "Outreach",
                              openLink: "text-emerald-900",
                            }
                          : entry.category === "cleanup"
                          ? {
                              icon: Trash2,
                              iconBox: "bg-gray-100 text-gray-500 border-gray-200",
                              pill: "bg-gray-100 text-gray-600 border-gray-200",
                              tag: "Cleaned",
                              openLink: "text-gray-700",
                            }
                          : {
                              icon: FileText,
                              iconBox: "bg-amber-50 text-amber-700 border-amber-200",
                              pill: "bg-amber-50 text-amber-800 border-amber-200",
                              tag: "Resume",
                              openLink: "text-amber-700",
                            };

                      const CategoryIcon = categoryTheme.icon;

                      return (
                        <div key={entry.id}>
                          <div className="rounded-xl border border-gray-200/80 bg-white px-4 py-3 hover:border-gray-300 transition-colors shadow-2xs">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                              <div className="flex items-start gap-3 min-w-0">
                                <span
                                  className={`mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${categoryTheme.iconBox}`}
                                >
                                  <CategoryIcon className="h-3.5 w-3.5" />
                                </span>
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-2 text-sm">
                                    <span
                                      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wide border ${categoryTheme.pill}`}
                                    >
                                      {categoryTheme.tag}
                                    </span>
                                    <span className="font-medium text-gray-900">{entry.label}</span>
                                    {entry.detail && <span className="text-xs text-gray-500">— {entry.detail}</span>}
                                  </div>

                                  {entry.chips && entry.chips.length > 0 && (
                                    <div className="flex flex-wrap gap-1.5 mt-1.5">
                                      {entry.chips.map((c) => (
                                        <span
                                          key={c.name}
                                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                                            c.ok ? "bg-sky-50 text-sky-700 border-sky-200" : "bg-gray-100 text-gray-600 border-gray-200"
                                          }`}
                                        >
                                          {c.ok ? <CheckCircle2 className="h-3 w-3 text-sky-600" /> : <AlertCircle className="h-3 w-3 text-gray-500" />}
                                          {c.name}: {c.count}
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center gap-3 shrink-0 text-xs text-gray-500 pl-10 sm:pl-0">
                                <span>
                                  {new Date(entry.ts).toLocaleTimeString(undefined, {
                                    hour: "numeric",
                                    minute: "2-digit",
                                  })}
                                </span>

                                {singleJobId && (
                                  <Link
                                    href={`/job/${singleJobId}`}
                                    className={`font-semibold hover:underline inline-flex items-center gap-0.5 ${categoryTheme.openLink}`}
                                  >
                                    Open <ArrowUpRight className="h-3 w-3" />
                                  </Link>
                                )}

                                {isMulti && (
                                  <button
                                    type="button"
                                    onClick={() => toggleGroup(entry.id)}
                                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border border-gray-200 bg-white text-[11px] font-medium text-gray-700 hover:bg-gray-100 cursor-pointer"
                                  >
                                    {isExpanded ? (
                                      <>
                                        Hide <ChevronUp className="h-3 w-3" />
                                      </>
                                    ) : (
                                      <>
                                        {entry.items.length} roles <ChevronDown className="h-3 w-3" />
                                      </>
                                    )}
                                  </button>
                                )}

                                <button
                                  type="button"
                                  title={isMulti ? `Permanently delete all ${entry.items.length} events` : "Permanently delete event"}
                                  aria-label="Delete timeline item"
                                  disabled={deletingId === entry.id}
                                  onClick={() =>
                                    handleDeleteEvents(
                                      entry.id,
                                      entry.items.map((i) => i.event_id)
                                    )
                                  }
                                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-gray-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  {deletingId === entry.id ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Trash2 className="h-3.5 w-3.5" />
                                  )}
                                </button>
                              </div>
                            </div>
                          </div>

                          {isMulti && isExpanded && (
                            <div className="mt-2 rounded-xl border border-gray-200 bg-gray-50/70 divide-y divide-gray-200/60 max-h-60 overflow-y-auto">
                              {entry.items.map((item) => (
                                <div key={item.event_id} className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs">
                                  <span className="text-gray-700 truncate">{formatRoleLabel(item)}</span>
                                  <div className="flex items-center gap-2 shrink-0">
                                    {item.job_id && (
                                      <Link
                                        href={`/job/${item.job_id}`}
                                        className="text-emerald-700 font-medium hover:underline inline-flex items-center gap-0.5"
                                      >
                                        Open <ArrowUpRight className="h-3 w-3" />
                                      </Link>
                                    )}
                                    <button
                                      type="button"
                                      title="Delete this event"
                                      disabled={deletingId === item.event_id}
                                      onClick={() => handleDeleteEvents(item.event_id, [item.event_id])}
                                      className="p-1 rounded text-gray-400 hover:text-red-600 hover:bg-red-50 cursor-pointer disabled:opacity-50"
                                    >
                                      <Trash2 className="h-3 w-3" />
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
