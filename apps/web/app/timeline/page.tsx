"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Search,
  FileText,
  Mail,
  ArrowUpRight,
  RefreshCw,
  Download,
  Loader2,
  ChevronDown,
  ChevronUp,
  Trash2,
  Compass,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Clock,
  RotateCw,
  FileCheck2,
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
  payload: Record<string, any>;
  error?: any;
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
  category: "search" | "resume" | "email" | "cleanup";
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
  const title = cleanDisplayText(evt.job_title || evt.payload?.title);
  const company = cleanDisplayText(evt.job_company || evt.payload?.company);
  if (title && company) return `${title} at ${company}`;
  if (title) return title;
  return "Role";
}

function getStageMeta(state: string): {
  label: string;
  step: number;
  barColor: string;
  pillClass: string;
  isStalled?: boolean;
  group: "in_progress_stage" | "review_stage" | "outreach_stage" | "attention_stage" | "removed";
} {
  switch (state) {
    case "shortlisted":
      return {
        label: "In Queue",
        step: 1,
        barColor: "bg-slate-400",
        pillClass: "bg-slate-100 text-slate-700 border-slate-200",
        group: "in_progress_stage",
      };
    case "tailoring":
      return {
        label: "AI Tailoring",
        step: 2,
        barColor: "bg-amber-400",
        pillClass: "bg-amber-50 text-amber-700 border-amber-200",
        group: "in_progress_stage",
      };
    case "tailor_failed":
      return {
        label: "Tailor Paused",
        step: 0,
        barColor: "bg-rose-500",
        pillClass: "bg-rose-50 text-rose-700 border-dashed border-rose-300",
        isStalled: true,
        group: "attention_stage",
      };
    case "tailored":
      return {
        label: "Resume Ready",
        step: 3,
        barColor: "bg-blue-500",
        pillClass: "bg-blue-50 text-blue-700 border-blue-200",
        group: "review_stage",
      };
    case "review_complete":
      return {
        label: "Email Unlocked",
        step: 4,
        barColor: "bg-indigo-500",
        pillClass: "bg-indigo-50 text-indigo-700 border-indigo-200",
        group: "review_stage",
      };
    case "composed":
      return {
        label: "Email Ready",
        step: 4,
        barColor: "bg-teal-500",
        pillClass: "bg-teal-50 text-teal-700 border-teal-200",
        group: "outreach_stage",
      };
    case "compose_blocked":
      return {
        label: "Email Blocked",
        step: 0,
        barColor: "bg-red-500",
        pillClass: "bg-red-50 text-red-700 border-dashed border-red-300",
        isStalled: true,
        group: "attention_stage",
      };
    case "approved":
    case "drafted":
      return {
        label: "Gmail Draft Saved",
        step: 5,
        barColor: "bg-emerald-500",
        pillClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
        group: "outreach_stage",
      };
    case "sent":
    case "replied":
      return {
        label: state === "replied" ? "Founder Replied" : "Email Sent",
        step: 5,
        barColor: "bg-emerald-600",
        pillClass: "bg-emerald-100 text-emerald-800 border-emerald-300",
        group: "outreach_stage",
      };
    case "skipped":
      return {
        label: "Removed",
        step: 0,
        barColor: "bg-gray-300",
        pillClass: "bg-gray-100 text-gray-500 border-gray-200",
        group: "removed",
      };
    default:
      return {
        label: state.replace(/_/g, " "),
        step: 1,
        barColor: "bg-slate-400",
        pillClass: "bg-slate-100 text-slate-700 border-slate-200",
        group: "in_progress_stage",
      };
  }
}

function formatRelativeTime(iso?: string | null): string {
  if (!iso) return "—";
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return "—";
  const diffMins = Math.floor((Date.now() - ts) / 60000);
  if (diffMins < 1) return "Just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  const diffHrs = Math.floor(diffMins / 60);
  if (diffHrs < 24) return `${diffHrs}h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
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
      for (const [name, info] of Object.entries<any>(p.source_status)) {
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
      category: "email",
      label: `Drafted email for ${role}`,
      detail: p.recipient_email ? `To ${p.recipient_email}` : "Ready to approve",
    };
  }
  if (t === "email.drafted" || t === "email.sent") {
    return {
      category: "email",
      label: `${t === "email.sent" ? "Sent email" : "Saved Gmail draft"} for ${role}`,
      detail: p.recipient_email || "Completed",
    };
  }
  if (t === "email.skipped") {
    return { category: "cleanup", label: `Removed ${role}`, detail: "Cleared from queue" };
  }
  if (t === "email.validation_failed") {
    return { category: "email", label: `Email paused for ${role}`, detail: "Needs quick verification" };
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
  const { isSearching, progressText, searchStatus } = usePipeline();
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [journeys, setJourneys] = useState<JobJourney[]>([]);
  const [viewMode, setViewMode] = useState<"roles" | "feed">("roles");
  const [stageFilter, setStageFilter] = useState<string>("active");
  const [feedFilter, setFeedFilter] = useState<"all" | GroupedEntry["category"]>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(20);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const liveRefreshRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const fetchTimeline = async () => {
    try {
      const res = await fetch("/api/pipeline/timeline?limit=150");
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

  const pipelineCounts = {
    all: activeJourneys.length,
    in_progress_stage: activeJourneys.filter((j) => getStageMeta(j.state).group === "in_progress_stage").length,
    review_stage: activeJourneys.filter((j) => getStageMeta(j.state).group === "review_stage").length,
    outreach_stage: activeJourneys.filter((j) => getStageMeta(j.state).group === "outreach_stage").length,
    attention_stage: activeJourneys.filter((j) => getStageMeta(j.state).group === "attention_stage").length,
  };

  const funnelTotal = Math.max(1, activeJourneys.length);

  const qLower = searchQuery.trim().toLowerCase();
  const filteredRoles = journeys.filter((j) => {
    const group = getStageMeta(j.state).group;
    if (group === "removed") return false;
    if (stageFilter !== "active" && stageFilter !== "all" && group !== stageFilter) return false;
    if (!qLower) return true;
    return `${cleanDisplayText(j.title)} ${cleanDisplayText(j.company)} ${j.location}`.toLowerCase().includes(qLower);
  });

  const shownRoles = filteredRoles.slice(0, visibleLimit);

  const dayBuckets = buildDayBuckets(events)
    .map((bucket) => ({
      ...bucket,
      entries: bucket.entries.filter((entry) => {
        if (feedFilter !== "all" && entry.category !== feedFilter) return false;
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

  const handleDeleteJob = async (jobId: string) => {
    setDeletingId(jobId);
    try {
      const res = await fetch(`/api/pipeline/jobs/${jobId}`, { method: "DELETE" });
      if (res.ok) {
        setJourneys((prev) => prev.filter((j) => j.job_id !== jobId));
        setEvents((prev) => prev.filter((e) => e.job_id !== jobId));
      }
    } finally {
      setDeletingId(null);
    }
  };

  const handleRetryTailor = async (jobId: string) => {
    setRetryingId(jobId);
    try {
      const res = await fetch(`/api/pipeline/jobs/${jobId}/tailor`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profile_id: "prof_default" }),
      });
      if (res.ok) {
        setJourneys((prev) =>
          prev.map((j) =>
            j.job_id === jobId ? { ...j, state: "tailoring", updated_at: new Date().toISOString() } : j
          )
        );
        fetchTimeline();
      }
    } finally {
      setRetryingId(null);
    }
  };

  const handleDeleteEvents = async (groupId: string, eventIds: string[]) => {
    setDeletingId(groupId);
    try {
      const res = await fetch("/api/pipeline/timeline", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event_ids: eventIds }),
      });
      if (res.ok) {
        const idSet = new Set(eventIds);
        setEvents((prev) => prev.filter((e) => !idSet.has(e.event_id)));
      }
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-5 py-4 px-4 sm:px-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
            Job Tracker
          </h1>
          <p className="text-muted-foreground text-sm">
            See where every application stands and review your recent job search activity.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setLoading(true);
              fetchTimeline();
            }}
            disabled={loading}
            className="gap-1.5 text-xs rounded-full"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </Button>
          <a href="/api/pipeline/export.csv" download>
            <Button variant="default" size="sm" className="gap-1.5 text-xs font-semibold rounded-full">
              <Download className="h-3.5 w-3.5" /> Export CSV
            </Button>
          </a>
        </div>
      </div>

      {isSearching && (
        <div className="p-3 rounded-xl bg-blue-50 border border-blue-200 text-xs font-medium text-blue-700 flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin shrink-0" />
          <span>{progressText || searchStatus || "Searching job boards... Progress updates automatically."}</span>
        </div>
      )}

      {/* Scalable Pipeline Funnel Overview Bar */}
      <Card className="p-5 border border-gray-200/80 bg-white rounded-2xl shadow-2xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-semibold text-gray-900">Pipeline Progress</div>
            <div className="text-xs text-gray-500">
              {activeJourneys.length} tracked job{activeJourneys.length === 1 ? "" : "s"} • Click any stage to filter
            </div>
          </div>
          <div className="text-xs text-gray-500">
            Searches run: <strong className="text-gray-900">{events.filter((e) => e.type === "search.completed").length}</strong>
          </div>
        </div>

        {/* Single Horizontal Segmented Progress Bar matching the 5 pipeline filters */}
        <div className="h-2.5 w-full rounded-full bg-gray-100 overflow-hidden flex">
          {pipelineCounts.outreach_stage > 0 && (
            <div
              style={{ width: `${(pipelineCounts.outreach_stage / funnelTotal) * 100}%` }}
              className="bg-emerald-500 transition-all"
              title={`Outreach: ${pipelineCounts.outreach_stage}`}
            />
          )}
          {pipelineCounts.review_stage > 0 && (
            <div
              style={{ width: `${(pipelineCounts.review_stage / funnelTotal) * 100}%` }}
              className="bg-blue-500 transition-all"
              title={`Resume Review: ${pipelineCounts.review_stage}`}
            />
          )}
          {pipelineCounts.in_progress_stage > 0 && (
            <div
              style={{ width: `${(pipelineCounts.in_progress_stage / funnelTotal) * 100}%` }}
              className="bg-amber-400 transition-all"
              title={`In Progress: ${pipelineCounts.in_progress_stage}`}
            />
          )}
          {pipelineCounts.attention_stage > 0 && (
            <div
              style={{ width: `${(pipelineCounts.attention_stage / funnelTotal) * 100}%` }}
              className="bg-rose-500 transition-all"
              title={`Needs Re-Tailor: ${pipelineCounts.attention_stage}`}
            />
          )}
        </div>

        {/* 5 Compact Pill Stage Filter Buttons */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {(
            [
              {
                id: "active",
                label: "All Jobs",
                count: pipelineCounts.all,
                dot: "bg-gray-900",
                activeClass: "bg-gray-900 text-white border-gray-900 shadow-xs",
                badgeActive: "bg-white/20 text-white",
              },
              {
                id: "in_progress_stage",
                label: "In Progress",
                count: pipelineCounts.in_progress_stage,
                dot: "bg-amber-400",
                activeClass: "bg-amber-50 text-amber-900 border-amber-300 shadow-xs",
                badgeActive: "bg-amber-200/80 text-amber-900",
              },
              {
                id: "review_stage",
                label: "Resume Review",
                count: pipelineCounts.review_stage,
                dot: "bg-blue-500",
                activeClass: "bg-blue-50 text-blue-900 border-blue-300 shadow-xs",
                badgeActive: "bg-blue-200/80 text-blue-900",
              },
              {
                id: "outreach_stage",
                label: "Outreach",
                count: pipelineCounts.outreach_stage,
                dot: "bg-emerald-500",
                activeClass: "bg-emerald-50 text-emerald-900 border-emerald-300 shadow-xs",
                badgeActive: "bg-emerald-200/80 text-emerald-900",
              },
              {
                id: "attention_stage",
                label: "Needs Re-Tailor",
                count: pipelineCounts.attention_stage,
                dot: "bg-rose-500",
                activeClass: "bg-rose-50 text-rose-900 border-rose-300 shadow-xs",
                badgeActive: "bg-rose-200/80 text-rose-900",
              },
            ] as const
          ).map((chip) => {
            const selected = viewMode === "roles" && stageFilter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => {
                  setViewMode("roles");
                  setStageFilter(chip.id);
                  setVisibleLimit(20);
                }}
                className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border transition-all cursor-pointer font-medium ${
                  selected
                    ? chip.activeClass
                    : "bg-white text-gray-700 border-gray-200 hover:bg-gray-50 hover:border-gray-300"
                }`}
              >
                <span className={`h-2 w-2 rounded-full ${selected && chip.id === "active" ? "bg-white" : chip.dot}`} />
                <span>{chip.label}</span>
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[11px] font-semibold ${
                    selected ? chip.badgeActive : "bg-gray-100 text-gray-700"
                  }`}
                >
                  {chip.count}
                </span>
              </button>
            );
          })}
        </div>
      </Card>

      {/* Main View Switcher + Search */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-gray-100/90 border border-gray-200/70 text-xs font-medium self-start">
          <button
            type="button"
            onClick={() => setViewMode("roles")}
            className={`px-3.5 py-1.5 rounded-lg transition-all cursor-pointer ${
              viewMode === "roles" ? "bg-white text-gray-900 shadow-xs font-semibold" : "text-gray-600 hover:text-gray-900"
            }`}
          >
            Tracked Jobs ({filteredRoles.length})
          </button>
          <button
            type="button"
            onClick={() => setViewMode("feed")}
            className={`px-3.5 py-1.5 rounded-lg transition-all cursor-pointer ${
              viewMode === "feed" ? "bg-white text-gray-900 shadow-xs font-semibold" : "text-gray-600 hover:text-gray-900"
            }`}
          >
            Recent Activity
          </button>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="h-3.5 w-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <Input
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setVisibleLimit(20);
            }}
            placeholder="Filter by role, company, or search..."
            className="h-8 pl-8 text-xs rounded-full bg-white"
          />
        </div>
      </div>

      {/* View Content */}
      {loading ? (
        <Card className="border border-gray-200/80 bg-white p-12 text-center text-gray-500 text-sm rounded-2xl">
          <Loader2 className="h-5 w-5 animate-spin mx-auto mb-2" />
          Loading timeline...
        </Card>
      ) : viewMode === "roles" ? (
        /* Scalable Compact Progress Table */
        filteredRoles.length === 0 ? (
          <Card className="border-dashed border-gray-300 bg-white p-12 text-center rounded-2xl space-y-3">
            <Compass className="h-8 w-8 text-gray-400 mx-auto" />
            <div className="text-base font-semibold text-gray-900">No roles match this filter</div>
            <p className="text-sm text-gray-500">Try another stage chip above or shortlist roles in Discovered.</p>
          </Card>
        ) : (
          <Card className="border border-gray-200/80 bg-white rounded-2xl shadow-xs overflow-hidden">
            <div className="hidden md:grid md:grid-cols-[minmax(0,1fr)_68px_225px_86px_150px] items-center gap-4 border-b border-gray-100 bg-gray-50/80 py-2.5 px-5 text-[11px] text-gray-500 font-semibold uppercase tracking-wider">
              <div>Role &amp; Company</div>
              <div className="text-center">Match</div>
              <div>Pipeline Stage</div>
              <div>Updated</div>
              <div className="text-right">Action</div>
            </div>

            <div className="divide-y divide-gray-100">
              {shownRoles.map((job) => {
                const meta = getStageMeta(job.state);
                const title = cleanDisplayText(job.title);
                const company = cleanDisplayText(job.company);

                return (
                  <div
                    key={job.job_id}
                    className="flex flex-col md:grid md:grid-cols-[minmax(0,1fr)_68px_225px_86px_150px] md:items-center gap-2 md:gap-4 py-3 px-5 hover:bg-gray-50/70 transition-colors text-sm"
                  >
                    <div className="min-w-0">
                      <Link
                        href={`/job/${job.job_id}`}
                        className="font-semibold text-gray-900 hover:text-primary transition-colors truncate block"
                        title={title}
                      >
                        {title}
                      </Link>
                      <div className="text-xs text-gray-500 truncate">
                        {company} • {job.location} • <span className="capitalize">{job.source}</span>
                      </div>
                    </div>

                    <div className="md:text-center">
                      {job.match_score !== null ? (
                        <span
                          className={`inline-flex px-2 py-0.5 rounded text-xs font-mono font-semibold ${
                            job.match_score >= 75
                              ? "bg-emerald-50 text-emerald-700"
                              : job.match_score >= 50
                              ? "bg-amber-50 text-amber-700"
                              : "bg-gray-100 text-gray-600"
                          }`}
                        >
                          {job.match_score}%
                        </span>
                      ) : (
                        <span className="text-xs text-gray-400">—</span>
                      )}
                    </div>

                    {/* Distinct Pipeline Stage Visual: dashed stalled pill vs progress meter + colored badge */}
                    <div className="flex items-center gap-2.5">
                      {meta.isStalled ? (
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border whitespace-nowrap ${meta.pillClass}`}
                        >
                          {job.state === "tailor_failed" ? (
                            <RotateCw className="h-3 w-3 shrink-0" />
                          ) : (
                            <AlertTriangle className="h-3 w-3 shrink-0" />
                          )}
                          {meta.label}
                        </span>
                      ) : (
                        <>
                          <div className="flex items-center gap-0.5 w-14 shrink-0" title={`Step ${meta.step} of 5`}>
                            {[1, 2, 3, 4, 5].map((n) => (
                              <span
                                key={n}
                                className={`h-1.5 flex-1 rounded-full ${
                                  n <= meta.step ? meta.barColor : "bg-gray-200"
                                }`}
                              />
                            ))}
                          </div>
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium border whitespace-nowrap ${meta.pillClass}`}
                          >
                            {job.state === "tailored" && <FileCheck2 className="h-3 w-3 shrink-0" />}
                            {job.state === "tailoring" && <Loader2 className="h-3 w-3 animate-spin shrink-0" />}
                            {meta.label}
                          </span>
                        </>
                      )}
                    </div>

                    <div className="text-xs text-gray-500 whitespace-nowrap">
                      {formatRelativeTime(job.updated_at)}
                    </div>

                    <div className="flex items-center md:justify-end gap-2 shrink-0">
                      {job.state === "tailor_failed" && (
                        <button
                          type="button"
                          onClick={() => handleRetryTailor(job.job_id)}
                          disabled={retryingId === job.job_id}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-rose-200 bg-rose-50/80 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                          title="Re-run AI resume tailoring for this role"
                        >
                          {retryingId === job.job_id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <RotateCw className="h-3 w-3" />
                          )}
                          Re-Tailor
                        </button>
                      )}
                      <Link
                        href={`/job/${job.job_id}`}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:text-emerald-800 hover:underline whitespace-nowrap"
                      >
                        Open <ArrowUpRight className="h-3 w-3" />
                      </Link>
                      <button
                        type="button"
                        title="Permanently delete this role"
                        aria-label={`Delete ${title}`}
                        disabled={deletingId === job.job_id}
                        onClick={() => handleDeleteJob(job.job_id)}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-gray-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {deletingId === job.job_id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {filteredRoles.length > shownRoles.length && (
              <div className="border-t border-gray-100 bg-gray-50/50 py-3 px-5 flex items-center justify-between text-xs text-gray-600">
                <span>
                  Showing {shownRoles.length} of {filteredRoles.length} roles
                </span>
                <button
                  type="button"
                  onClick={() => setVisibleLimit((v) => v + 25)}
                  className="px-3.5 py-1.5 rounded-full bg-white border border-gray-200 font-medium text-gray-800 hover:bg-gray-50 cursor-pointer"
                >
                  Show 25 more
                </button>
              </div>
            )}
          </Card>
        )
      ) : (
        /* Day-Grouped Chronological Vertical Timeline Rail */
        <Card className="border border-gray-200/80 bg-white rounded-2xl shadow-xs overflow-hidden">
          <div className="flex flex-wrap items-center gap-1.5 px-5 py-3 border-b border-gray-100 bg-gray-50/70 text-xs font-medium">
            {(
              [
                { id: "all", label: "All" },
                { id: "search", label: "Job Searches" },
                { id: "resume", label: "Resumes" },
                { id: "email", label: "Emails" },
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
          </div>

          {dayBuckets.length === 0 ? (
            <div className="p-12 text-center text-sm text-gray-500">No chronological events match this filter.</div>
          ) : (
            <div className="p-5 sm:p-6 space-y-8">
              {dayBuckets.map((bucket) => (
                <div key={bucket.dateKey} className="space-y-3">
                  <div className="text-xs font-semibold uppercase tracking-wider text-gray-500 flex items-center gap-2">
                    <Clock className="h-3.5 w-3.5" />
                    <span>{bucket.dateLabel}</span>
                  </div>

                  <div className="relative pl-5 border-l-2 border-gray-200 space-y-4 ml-1.5">
                    {bucket.entries.map((entry) => {
                      const isExpanded = expandedGroups.has(entry.id);
                      const isMulti = entry.items.length > 1;
                      const singleJobId = !isMulti ? entry.items[0]?.job_id : undefined;

                      const dotColor =
                        entry.category === "search"
                          ? "bg-blue-500"
                          : entry.category === "email"
                          ? "bg-emerald-500"
                          : entry.category === "cleanup"
                          ? "bg-gray-400"
                          : "bg-violet-500";

                      return (
                        <div key={entry.id} className="relative">
                          <span
                            className={`absolute -left-[25px] top-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-white ${dotColor}`}
                          />

                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2 text-sm">
                                <span className="font-medium text-gray-900">{entry.label}</span>
                                {entry.detail && <span className="text-xs text-gray-500">— {entry.detail}</span>}
                              </div>

                              {entry.chips && entry.chips.length > 0 && (
                                <div className="flex flex-wrap gap-1.5 mt-1.5">
                                  {entry.chips.map((c) => (
                                    <span
                                      key={c.name}
                                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border ${
                                        c.ok ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-amber-50 text-amber-700 border-amber-200"
                                      }`}
                                    >
                                      {c.ok ? <CheckCircle2 className="h-3 w-3" /> : <AlertCircle className="h-3 w-3" />}
                                      {c.name}: {c.count}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>

                            <div className="flex items-center gap-3 shrink-0 text-xs text-gray-500">
                              <span>
                                {new Date(entry.ts).toLocaleTimeString(undefined, {
                                  hour: "numeric",
                                  minute: "2-digit",
                                })}
                              </span>

                              {singleJobId && (
                                <Link
                                  href={`/job/${singleJobId}`}
                                  className="text-emerald-700 font-semibold hover:underline inline-flex items-center gap-0.5"
                                >
                                  Open <ArrowUpRight className="h-3 w-3" />
                                </Link>
                              )}

                              {isMulti && (
                                <button
                                  type="button"
                                  onClick={() => toggleGroup(entry.id)}
                                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border border-gray-200 bg-gray-50 text-[11px] font-medium text-gray-700 hover:bg-gray-100 cursor-pointer"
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
