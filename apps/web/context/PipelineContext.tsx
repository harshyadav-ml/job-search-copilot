/**
 * apps/web/context/PipelineContext.tsx
 *
 * Persistent top-level context that holds all in-flight pipeline state.
 * Lives in RootLayout so it NEVER unmounts when the user navigates between
 * Search / Shortlist / Jobs / Timeline tabs.
 *
 * Key responsibilities:
 *  - Tracks the active search ID and its status across route changes.
 *  - Runs a single setInterval that keeps polling /api/pipeline/search/{id}
 *    while a search is running — the interval is NOT tied to any page component.
 *  - Exposes isSearching, searchStatus, sourceStatus, progressText, and jobs
 *    so every page can consume them without duplicating fetch logic.
 *  - Provides startSearch() so page.tsx delegates the full search lifecycle here.
 *  - Rehydrates on initial mount by checking /api/pipeline/jobs so a page
 *    refresh does not lose context.
 */

"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { usePathname, useRouter } from "next/navigation";

// ── Types ────────────────────────────────────────────────────────────────────

export interface SourceStatus {
  status: "queued" | "ok" | "degraded" | "failed" | "running";
  count: number;
  error?: string | null;
}

export interface PipelineJob {
  job_id: string;
  title?: string;
  company?: string;
  source?: string;
  location?: string;
  url?: string;
  apply_url?: string | null;
  state?: string;
  match_score?: number | null;
  posted_date?: string | null;
  top_matches?: string[];
  top_gaps?: string[];
  updated_at?: string;
}

export type SearchPhase = "idle" | "searching" | "completed" | "failed";

interface PipelineContextValue {
  /** Whether a search is currently running (queued or running). */
  isSearching: boolean;
  /** Current search lifecycle phase for clear UI feedback. */
  searchPhase: SearchPhase;
  /** Number of roles found in the most recently completed search. */
  lastSearchFoundCount: number;
  /** Reset the completed/failed banner state back to idle when starting a fresh query edit. */
  resetSearchFeedback: () => void;
  /** Active or most recent search ID, or null if none. */
  activeSearchId: string | null;
  /** Query string for the active/most recent search. */
  activeSearchQuery: string | null;
  /** Job IDs returned by the current/most recent search. */
  activeSearchJobIds: string[];
  /** Human-readable status string shown in the UI. */
  searchStatus: string | null;
  /** Per-source status (remoteok, naukri, wellfound). */
  sourceStatus: Record<string, SourceStatus>;
  /** Progress text from the discovery service e.g. "remoteok: 12 found · naukri: scraping..." */
  progressText: string;
  /** All jobs discovered so far (partial while scraping). */
  jobs: PipelineJob[];
  /** Whether outreach dispatch runs in simulation (DRY RUN) or live send mode. */
  isDryRun: boolean;
  setIsDryRun: (value: boolean) => void;
  toggleDryRun: () => void;
  /** Live remaining outreach quota from outreach service. */
  outreachLimits: {
    dailyRemaining: number;
    sessionRemaining: number;
    outreachOnline: boolean;
    allowLiveDispatch: boolean;
  };
  refreshOutreachStatus: () => Promise<void>;
  /** Start a new search — delegates lifecycle management to the context. */
  startSearch: (
    query: string,
    sources: string[],
    limitPerSource?: number
  ) => Promise<void>;
  /** Manually refresh the jobs list. */
  refreshJobs: () => Promise<void>;
}

const PipelineContext = createContext<PipelineContextValue>({
  isSearching: false,
  searchPhase: "idle",
  lastSearchFoundCount: 0,
  resetSearchFeedback: () => {},
  activeSearchId: null,
  activeSearchQuery: null,
  activeSearchJobIds: [],
  searchStatus: null,
  sourceStatus: {},
  progressText: "",
  jobs: [],
  isDryRun: true,
  setIsDryRun: () => {},
  toggleDryRun: () => {},
  outreachLimits: { dailyRemaining: 10, sessionRemaining: 5, outreachOnline: false, allowLiveDispatch: false },
  refreshOutreachStatus: async () => {},
  startSearch: async () => {},
  refreshJobs: async () => {},
});

export function usePipeline() {
  return useContext(PipelineContext);
}

// ── Provider ─────────────────────────────────────────────────────────────────

const POLL_INTERVAL_MS = 2500; // How often to poll while search is running
const MAX_POLL_ATTEMPTS = 60;  // 60 × 2.5s = 2.5 minutes max

export function PipelineProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [isSearching, setIsSearching] = useState(false);
  const [searchPhase, setSearchPhase] = useState<SearchPhase>("idle");
  const [lastSearchFoundCount, setLastSearchFoundCount] = useState(0);
  const [activeSearchId, setActiveSearchId] = useState<string | null>(null);
  const [activeSearchQuery, setActiveSearchQuery] = useState<string | null>(null);
  const [activeSearchJobIds, setActiveSearchJobIds] = useState<string[]>([]);
  const [searchStatus, setSearchStatus] = useState<string | null>(null);
  const [sourceStatus, setSourceStatus] = useState<Record<string, SourceStatus>>({});
  const [progressText, setProgressText] = useState("");
  const [jobs, setJobs] = useState<PipelineJob[]>([]);
  const [isDryRun, setIsDryRunState] = useState(true);
  const [outreachLimits, setOutreachLimits] = useState({
    dailyRemaining: 10,
    sessionRemaining: 5,
    outreachOnline: false,
    allowLiveDispatch: false,
  });

  // Refs for the polling interval and auth rehydration
  const pollIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pollAttemptsRef = useRef(0);
  const didRehydrateRef = useRef(false);

  const stopPolling = useCallback(() => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
    pollAttemptsRef.current = 0;
  }, []);

  const handleUnauthorized = useCallback(() => {
    stopPolling();
    setIsSearching(false);
    didRehydrateRef.current = false;
    if (pathname !== "/unlock") {
      router.push("/unlock");
    }
  }, [pathname, router, stopPolling]);

  const setIsDryRun = useCallback((value: boolean) => {
    setIsDryRunState(value);
    try {
      window.localStorage.setItem("closer_dry_run", value ? "true" : "false");
    } catch {}
  }, []);

  const toggleDryRun = useCallback(() => {
    setIsDryRunState((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("closer_dry_run", next ? "true" : "false");
      } catch {}
      return next;
    });
  }, []);

  const refreshOutreachStatus = useCallback(async () => {
    if (pathname === "/unlock") return;
    try {
      const res = await fetch("/api/pipeline/status", { cache: "no-store" });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (res.ok) {
        const data = await res.json();
        const isOnline = Boolean(data.outreach_online);
        setOutreachLimits((prev) => ({
          dailyRemaining:
            isOnline && typeof data.daily_sends_remaining === "number"
              ? data.daily_sends_remaining
              : prev.dailyRemaining,
          sessionRemaining:
            isOnline && typeof data.session_sends_remaining === "number"
              ? data.session_sends_remaining
              : prev.sessionRemaining,
          outreachOnline: isOnline,
          allowLiveDispatch: isOnline ? Boolean(data.allow_live_dispatch) : prev.allowLiveDispatch,
        }));
      }
    } catch {}
  }, [handleUnauthorized, pathname]);

  // ── Helpers ───────────────────────────────────────────────────────────────

  const refreshJobs = useCallback(async () => {
    if (pathname === "/unlock") return;
    try {
      const res = await fetch("/api/pipeline/jobs");
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.jobs)) {
          setJobs(data.jobs);
        }
      }
    } catch {
      // Non-fatal
    }
  }, [handleUnauthorized, pathname]);

  // ── Core polling function ─────────────────────────────────────────────────

  const pollSearch = useCallback(
    async (searchId: string) => {
      pollAttemptsRef.current += 1;

      if (pollAttemptsRef.current > MAX_POLL_ATTEMPTS) {
        stopPolling();
        setIsSearching(false);
        setSearchStatus("Search is taking longer than expected. Check Shortlist shortly.");
        return;
      }

      try {
        const res = await fetch(`/api/pipeline/search/${searchId}`);
        if (res.status === 401) {
          handleUnauthorized();
          return;
        }
        if (!res.ok) return;

        const data = await res.json();

        // Update source status display
        if (data.source_status && typeof data.source_status === "object") {
          setSourceStatus(data.source_status);
        }

        // Update progress text if available
        if (data.progress_text) {
          setProgressText(data.progress_text);
          setSearchStatus(data.progress_text);
        }

        // Merge any partial jobs returned mid-search into local state
        if (Array.isArray(data.jobs) && data.jobs.length > 0) {
          const incomingIds = (data.jobs as PipelineJob[]).map((j) => j.job_id);
          setActiveSearchJobIds((prev) => Array.from(new Set([...prev, ...incomingIds])));
          setJobs((prev) => {
            const existingIds = new Set(prev.map((j) => j.job_id));
            const newJobs = (data.jobs as PipelineJob[]).filter(
              (j) => !existingIds.has(j.job_id)
            );
            return newJobs.length > 0 ? [...prev, ...newJobs] : prev;
          });
          await refreshJobs();
        }

        if (data.status === "completed") {
          stopPolling();
          setIsSearching(false);
          const jobCount = Array.isArray(data.jobs) ? data.jobs.length : 0;
          setLastSearchFoundCount(jobCount);
          setSearchPhase("completed");
          setSearchStatus(`Done — found ${jobCount} matching roles.`);
          // Final full refresh from DB to get all pipeline metadata
          await refreshJobs();
        } else if (data.status === "failed") {
          stopPolling();
          setIsSearching(false);
          setSearchPhase("failed");
          setSearchStatus(`Search failed: ${data.error || "Please try again."}`);
        }
        // If status is "queued" or "running", keep polling
      } catch {
        // Keep polling on transient errors
      }
    },
    [stopPolling, refreshJobs, handleUnauthorized]
  );

  // ── startSearch ───────────────────────────────────────────────────────────

  const startSearch = useCallback(
    async (query: string, sources: string[], limitPerSource = 20) => {
      // Cancel any existing poll
      stopPolling();

      setIsSearching(true);
      setSearchPhase("searching");
      setLastSearchFoundCount(0);
      setActiveSearchQuery(query);
      setActiveSearchJobIds([]);
      setSearchStatus("Scraping live startup feeds across platforms...");
      setProgressText("");
      setSourceStatus(
        Object.fromEntries(
          sources.map((s) => [s, { status: "queued" as const, count: 0 }])
        )
      );

      let searchId: string;
      try {
        const res = await fetch("/api/pipeline/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query, sources, limit_per_source: limitPerSource }),
        });

        if (res.status === 401) {
          handleUnauthorized();
          return;
        }
        if (!res.ok) {
          const errJson = await res.json().catch(() => null);
          throw new Error(
            errJson?.error?.message || errJson?.message || "Search submission failed"
          );
        }

        const data = await res.json();
        searchId = data.search_id;
        setActiveSearchId(searchId);
        try {
          window.localStorage.setItem(
            "closer_last_search",
            JSON.stringify({ searchId, query })
          );
        } catch {}
        setSearchStatus("Searching live startup feeds across platforms...");
      } catch (err) {
        setSearchStatus(`Error: ${(err as Error).message}`);
        setIsSearching(false);
        setSearchPhase("failed");
        return;
      }

      // Start polling — this interval lives in context, NOT in the page component.
      // Navigating between tabs will NOT cancel it.
      pollAttemptsRef.current = 0;
      pollIntervalRef.current = setInterval(() => {
        pollSearch(searchId);
      }, POLL_INTERVAL_MS);
    },
    [stopPolling, pollSearch, handleUnauthorized]
  );

  // ── Rehydrate on mount ────────────────────────────────────────────────────

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("closer_dry_run");
      if (saved === "false") setIsDryRunState(false);
      const lastSearchRaw = window.localStorage.getItem("closer_last_search");
      if (lastSearchRaw) {
        const parsed = JSON.parse(lastSearchRaw);
        if (parsed?.searchId) setActiveSearchId(parsed.searchId);
        if (parsed?.query) setActiveSearchQuery(parsed.query);
      }
    } catch {}

    if (pathname === "/unlock") {
      stopPolling();
      setIsSearching(false);
      didRehydrateRef.current = false;
      return;
    }
    if (didRehydrateRef.current) return;
    didRehydrateRef.current = true;
    refreshJobs();
    refreshOutreachStatus();
  }, [pathname, refreshJobs, refreshOutreachStatus, stopPolling]);

  // ── Cleanup on unmount (page navigation outside the app won't trigger this) ──

  useEffect(() => {
    return () => {
      stopPolling();
    };
  }, [stopPolling]);

  const resetSearchFeedback = useCallback(() => {
    setSearchPhase((prev) => (prev === "completed" || prev === "failed" ? "idle" : prev));
  }, []);

  // ── Context value ─────────────────────────────────────────────────────────

  return (
    <PipelineContext.Provider
      value={{
        isSearching,
        searchPhase,
        lastSearchFoundCount,
        resetSearchFeedback,
        activeSearchId,
        activeSearchQuery,
        activeSearchJobIds,
        searchStatus,
        sourceStatus,
        progressText,
        jobs,
        isDryRun,
        setIsDryRun,
        toggleDryRun,
        outreachLimits,
        refreshOutreachStatus,
        startSearch,
        refreshJobs,
      }}
    >
      {children}
    </PipelineContext.Provider>
  );
}
