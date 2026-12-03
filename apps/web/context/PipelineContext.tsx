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

interface PipelineContextValue {
  /** Whether a search is currently running (queued or running). */
  isSearching: boolean;
  /** Active search ID, or null if none. */
  activeSearchId: string | null;
  /** Human-readable status string shown in the UI. */
  searchStatus: string | null;
  /** Per-source status (remoteok, naukri, wellfound). */
  sourceStatus: Record<string, SourceStatus>;
  /** Progress text from the discovery service e.g. "remoteok: 12 found · naukri: scraping..." */
  progressText: string;
  /** All jobs discovered so far (partial while scraping). */
  jobs: PipelineJob[];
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
  activeSearchId: null,
  searchStatus: null,
  sourceStatus: {},
  progressText: "",
  jobs: [],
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
  const [isSearching, setIsSearching] = useState(false);
  const [activeSearchId, setActiveSearchId] = useState<string | null>(null);
  const [searchStatus, setSearchStatus] = useState<string | null>(null);
  const [sourceStatus, setSourceStatus] = useState<Record<string, SourceStatus>>({});
  const [progressText, setProgressText] = useState("");
  const [jobs, setJobs] = useState<PipelineJob[]>([]);

  // Refs for the polling interval — not stored in state so they don't cause re-renders
  const pollIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pollAttemptsRef = useRef(0);

  // ── Helpers ───────────────────────────────────────────────────────────────

  const stopPolling = useCallback(() => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
    pollAttemptsRef.current = 0;
  }, []);

  const refreshJobs = useCallback(async () => {
    try {
      const res = await fetch("/api/pipeline/jobs");
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.jobs)) {
          setJobs(data.jobs);
        }
      }
    } catch {
      // Non-fatal
    }
  }, []);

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
          setJobs((prev) => {
            const existingIds = new Set(prev.map((j) => j.job_id));
            const newJobs = (data.jobs as PipelineJob[]).filter(
              (j) => !existingIds.has(j.job_id)
            );
            return newJobs.length > 0 ? [...prev, ...newJobs] : prev;
          });
        }

        if (data.status === "completed") {
          stopPolling();
          setIsSearching(false);
          const jobCount = Array.isArray(data.jobs) ? data.jobs.length : 0;
          setSearchStatus(`Done — found ${jobCount} matching jobs.`);
          // Final full refresh from DB to get all pipeline metadata
          await refreshJobs();
        } else if (data.status === "failed") {
          stopPolling();
          setIsSearching(false);
          setSearchStatus(`Search failed: ${data.error || "Please try again."}`);
        }
        // If status is "queued" or "running", keep polling
      } catch {
        // Keep polling on transient errors
      }
    },
    [stopPolling, refreshJobs]
  );

  // ── startSearch ───────────────────────────────────────────────────────────

  const startSearch = useCallback(
    async (query: string, sources: string[], limitPerSource = 20) => {
      // Cancel any existing poll
      stopPolling();

      setIsSearching(true);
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

        if (!res.ok) {
          const errJson = await res.json().catch(() => null);
          throw new Error(
            errJson?.error?.message || errJson?.message || "Search submission failed"
          );
        }

        const data = await res.json();
        searchId = data.search_id;
        setActiveSearchId(searchId);
        setSearchStatus("Searching live startup feeds across platforms...");
      } catch (err) {
        setSearchStatus(`Error: ${(err as Error).message}`);
        setIsSearching(false);
        return;
      }

      // Start polling — this interval lives in context, NOT in the page component.
      // Navigating between tabs will NOT cancel it.
      pollAttemptsRef.current = 0;
      pollIntervalRef.current = setInterval(() => {
        pollSearch(searchId);
      }, POLL_INTERVAL_MS);
    },
    [stopPolling, pollSearch]
  );

  // ── Rehydrate on mount ────────────────────────────────────────────────────

  useEffect(() => {
    // Load any existing pipeline jobs from Supabase/DB on initial mount
    // so the Shortlist and Jobs tabs are populated immediately
    refreshJobs();
  }, [refreshJobs]);

  // ── Cleanup on unmount (page navigation outside the app won't trigger this) ──

  useEffect(() => {
    return () => {
      stopPolling();
    };
  }, [stopPolling]);

  // ── Context value ─────────────────────────────────────────────────────────

  return (
    <PipelineContext.Provider
      value={{
        isSearching,
        activeSearchId,
        searchStatus,
        sourceStatus,
        progressText,
        jobs,
        startSearch,
        refreshJobs,
      }}
    >
      {children}
    </PipelineContext.Provider>
  );
}
