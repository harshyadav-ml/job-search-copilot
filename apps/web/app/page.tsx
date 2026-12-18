"use client";

import React, { useState } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, AlertCircle, User } from "lucide-react";
import { Footer } from "@/components/Footer";
import { HumanizedEmailsSection } from "@/components/HumanizedEmailsSection";
import { usePipeline } from "@/context/PipelineContext";

export default function LandingPage() {
  const {
    isSearching,
    searchPhase,
    lastSearchFoundCount,
    activeSearchJobIds,
    searchStatus,
    sourceStatus,
    startSearch,
    resetSearchFeedback,
  } = usePipeline();
  const [query, setQuery] = useState("");
  const [queryHint, setQueryHint] = useState<string | null>(null);
  const [sources, setSources] = useState<Record<string, boolean>>({
    remoteok: true,
    wellfound: true,
    naukri: true,
  });

  const toggleSource = (src: string) => {
    resetSearchFeedback();
    setQueryHint(null);
    setSources((prev) => {
      const nextValue = !prev[src];
      const next = { ...prev, [src]: nextValue };
      const remaining = Object.values(next).filter(Boolean).length;
      if (remaining === 0) {
        setQueryHint("Keep at least one job feed selected.");
        return prev;
      }
      return next;
    });
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSearching) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setQueryHint("Enter a role, skill, or location (or pick an example below).");
      document.getElementById("search-query-input")?.focus();
      return;
    }
    setQueryHint(null);
    const activeSources = Object.keys(sources).filter((k) => sources[k]);
    // Delegates to PipelineContext — polling continues even if user navigates away
    await startSearch(trimmed, activeSources, 20);
  };

  const liveFoundCount = lastSearchFoundCount > 0 ? lastSearchFoundCount : activeSearchJobIds.length;

  return (
    <div className="bg-white min-h-screen text-gray-900 selection:bg-[#25D366]/20">
      {/* ── 1. Hero Section ────────────────────────────────────────── */}
      <section className="py-20 md:py-32 max-w-screen-xl mx-auto px-4 sm:px-6 flex flex-col items-center text-center">
        <div className="max-w-3xl flex flex-col items-center">
          {isSearching ? (
            <Link
              href="/shortlist"
              className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full border border-emerald-200 text-xs font-medium text-emerald-900 mb-8 bg-emerald-50/90 hover:bg-emerald-100/80 transition-colors shadow-xs"
            >
              <span className="h-2 w-2 rounded-full bg-[#25D366] animate-pulse shrink-0" />
              <span>
                Scanning live feeds{liveFoundCount > 0 ? ` (${liveFoundCount} found so far)` : "…"}
              </span>
              <span className="inline-flex items-center gap-0.5 font-semibold text-emerald-700">
                View live <ArrowRight className="h-3 w-3" />
              </span>
            </Link>
          ) : searchPhase === "completed" ? (
            <Link
              href="/shortlist"
              className={`inline-flex items-center gap-2 px-4 py-1.5 rounded-full border text-xs font-medium mb-8 transition-all shadow-xs ${
                liveFoundCount > 0
                  ? "border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100/80"
                  : "border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100/80"
              }`}
            >
              <CheckCircle2
                className={`h-3.5 w-3.5 shrink-0 ${
                  liveFoundCount > 0 ? "text-[#25D366]" : "text-amber-600"
                }`}
              />
              <span>
                {liveFoundCount > 0
                  ? `Search complete — ${liveFoundCount} live ${liveFoundCount === 1 ? "role" : "roles"} added to Discovered`
                  : "Search complete — no matching roles returned for this query"}
              </span>
              <span
                className={`inline-flex items-center gap-0.5 font-semibold ${
                  liveFoundCount > 0 ? "text-emerald-700" : "text-amber-800"
                }`}
              >
                Open Discovered <ArrowRight className="h-3 w-3" />
              </span>
            </Link>
          ) : searchPhase === "failed" ? (
            <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full border border-red-200 text-xs font-medium text-red-800 mb-8 bg-red-50 shadow-xs">
              <AlertCircle className="h-3.5 w-3.5 text-red-600 shrink-0" />
              <span>{searchStatus || "Search could not complete. Please try again."}</span>
            </div>
          ) : (
            <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full border border-gray-200 text-xs font-medium text-gray-600 mb-8 bg-white shadow-xs">
              <span>☀️</span>
              <span>The Closer — Unattended Startup Job Discovery & Outreach</span>
            </div>
          )}

          <h1 className="font-serif tracking-tight text-gray-900 text-5xl sm:text-6xl md:text-7xl font-normal leading-[1.12] mb-6">
            Find high-growth startup jobs before they&apos;re even posted.
          </h1>

          <p className="font-sans text-gray-600 text-lg sm:text-xl font-normal leading-relaxed mb-10">
            We scrape startup roles across RemoteOK, Wellfound, and Naukri in real time, tailor your resume strictly to evidenced experience, and land warm intros straight with founders.
          </p>

          {/* Search Input & WhatsApp Green Main CTA */}
          <form onSubmit={handleSearch} className="w-full max-w-2xl flex flex-col items-center gap-4">
            <div
              className={`relative w-full overflow-hidden rounded-full border bg-white p-2 flex flex-col sm:flex-row items-center gap-3 transition-all duration-300 ${
                isSearching
                  ? "border-emerald-400/90 ring-4 ring-emerald-500/10 shadow-sm"
                  : "border-gray-200 shadow-xs focus-within:border-gray-400"
              }`}
            >
              <input
                id="search-query-input"
                type="text"
                className="w-full bg-transparent px-6 py-3 font-sans text-base text-gray-900 placeholder-gray-400 focus:outline-none rounded-full"
                placeholder="e.g. find founding engineer or ML intern roles in bangalore"
                value={query}
                onChange={(e) => {
                  resetSearchFeedback();
                  if (queryHint) setQueryHint(null);
                  setQuery(e.target.value);
                }}
                disabled={isSearching}
              />
              <button
                type="submit"
                disabled={isSearching}
                className={`w-full sm:w-auto rounded-full px-8 py-3.5 font-medium flex items-center justify-center gap-2 transition-all cursor-pointer shrink-0 ${
                  isSearching
                    ? "bg-gray-900 text-white shadow-xs"
                    : "bg-[#25D366] text-white hover:scale-[1.02]"
                }`}
              >
                {isSearching ? (
                  <>
                    <span className="h-2 w-2 rounded-full bg-[#25D366] animate-ping shrink-0" />
                    <span>Scanning Feeds…</span>
                  </>
                ) : (
                  <span>Find me a startup job</span>
                )}
              </button>
              {isSearching && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute bottom-0 left-0 right-0 h-[2px] bg-gradient-to-r from-transparent via-[#25D366] to-transparent animate-pulse"
                />
              )}
            </div>

            {/* Sources Pills — transform live in place during/after search without extra bars below */}
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1.5">
              <span className="text-xs font-sans text-gray-500 font-medium mr-0.5">
                {isSearching
                  ? "Scanning:"
                  : searchPhase === "completed" || searchPhase === "failed"
                  ? "Searched:"
                  : "Sources:"}
              </span>
              {(["remoteok", "wellfound", "naukri"] as const).map((src) => {
                const active = sources[src];
                const showLiveCounts = isSearching || searchPhase === "completed" || searchPhase === "failed";
                const live = showLiveCounts ? sourceStatus[src] : undefined;
                const liveOk = live?.status === "ok";
                const liveUnavailable =
                  live?.status === "failed" ||
                  (live?.status === "degraded" && (Boolean(live?.error) || !isSearching));
                const livePending = isSearching && active && !liveOk && !liveUnavailable;

                return (
                  <button
                    key={src}
                    type="button"
                    disabled={isSearching}
                    title={live?.error || undefined}
                    onClick={() => toggleSource(src)}
                    className={`inline-flex h-7 items-center gap-1.5 px-3 rounded-full text-xs font-sans font-medium border transition-all ${
                      isSearching ? "cursor-default" : "cursor-pointer"
                    } ${
                      liveOk
                        ? "border-emerald-300 bg-emerald-50 text-emerald-800 shadow-2xs"
                        : liveUnavailable
                        ? "border-amber-200 bg-amber-50/70 text-amber-900"
                        : livePending
                        ? "border-emerald-200 bg-white text-gray-900 shadow-2xs"
                        : active
                        ? "border-gray-900 text-gray-900 bg-white"
                        : "border-gray-200 text-gray-500 hover:border-gray-300"
                    }`}
                  >
                    {livePending && (
                      <span className="h-1.5 w-1.5 rounded-full bg-[#25D366] animate-pulse shrink-0" />
                    )}
                    <span className="capitalize">{src}</span>
                    {showLiveCounts && active && live ? (
                      <span
                        className={`text-[11px] font-sans font-semibold ${
                          liveOk ? "text-emerald-700" : liveUnavailable ? "text-amber-700" : "text-gray-500"
                        }`}
                      >
                        {liveOk ? `· ${live.count}` : liveUnavailable ? "· unavailable" : ""}
                      </span>
                    ) : (
                      <span>{active ? "☀️" : "⚪"}</span>
                    )}
                  </button>
                );
              })}
            </div>

            {queryHint && (
              <p className="text-xs font-sans text-amber-700 font-medium" role="status">
                {queryHint}
              </p>
            )}

            {!isSearching && (
              <div className="flex flex-wrap items-center justify-center gap-1.5 pt-0.5 text-[11px] text-gray-500">
                <span>Try:</span>
                {[
                  "find machine learning intern roles in bangalore",
                  "founding engineer python remote",
                  "backend engineer fastapi startup",
                ].map((sample) => (
                  <button
                    key={sample}
                    type="button"
                    onClick={() => {
                      resetSearchFeedback();
                      setQueryHint(null);
                      setQuery(sample);
                      document.getElementById("search-query-input")?.focus();
                    }}
                    className="rounded-full border border-gray-200 bg-gray-50/80 px-2.5 py-0.5 text-gray-600 hover:border-gray-300 hover:bg-white hover:text-gray-900 transition-colors cursor-pointer"
                  >
                    {sample}
                  </button>
                ))}
              </div>
            )}
          </form>
        </div>
      </section>

      {/* ── 2. SaaS Testimonial Card ──────────────────────────────────── */}
      <section className="py-20 md:py-32 max-w-screen-xl mx-auto px-4 sm:px-6 flex flex-col items-center">
        <div className="w-full max-w-3xl bg-white border border-gray-100 shadow-[0_8px_30px_rgb(0,0,0,0.04)] rounded-3xl p-6 sm:p-10 flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-gray-100 pb-4">
            <div className="flex items-center gap-3">
              <div className="h-11 w-11 rounded-full bg-gradient-to-tr from-amber-400 via-rose-500 to-purple-600 p-[2px] shrink-0 shadow-xs">
                <div className="h-full w-full rounded-full bg-white flex items-center justify-center">
                  <User className="h-5 w-5 text-gray-800" strokeWidth={1.75} />
                </div>
              </div>
              <div className="text-left">
                <div className="font-semibold text-sm text-gray-900">Andrew</div>
                <div className="text-xs font-sans text-gray-500">Software Engineer • Startup Candidate</div>
              </div>
            </div>
            <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 border border-emerald-200/80 px-3 py-1 text-[11px] font-sans font-medium text-emerald-700">
              <CheckCircle2 className="h-3 w-3 shrink-0" />
              <span>Verified User</span>
            </div>
          </div>

          <blockquote className="text-left font-sans text-gray-700 text-sm sm:text-base leading-relaxed py-2">
            &ldquo;I used to spend hours tweaking my resume for every startup posting. The Closer pulls real roles, rewrites my bullets strictly from what I&apos;ve actually built, and lets me review every email before it goes out. Got three founder replies my first week without sending a single generic cold email.&rdquo;
          </blockquote>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-4 border-t border-gray-100 text-xs font-sans text-gray-500">
            <span className="inline-flex items-center gap-1.5 font-medium text-gray-800">
              <span>🚀</span>
              3 founder replies in week 1
            </span>
            <span className="inline-flex items-center gap-1 text-gray-500">
              <span>✅</span>
              <span>Reviewed &amp; approved before send</span>
            </span>
          </div>
        </div>

        {/* Small Companion Bubble */}
        <div className="mt-6 self-center md:self-end bg-white border border-gray-100 shadow-[0_8px_30px_rgb(0,0,0,0.04)] rounded-full px-6 py-3 text-xs font-sans text-gray-600 flex items-center gap-2">
          <span>💬</span>
          <span>&ldquo;Zero fluff — <strong className="text-gray-900">every claim matches my real projects</strong>.&rdquo;</span>
        </div>
      </section>

      {/* ── 3. The 3-Column Editorial Guarantees Grid ─────────────────── */}
      <section className="py-20 md:py-32 w-full max-w-screen-xl mx-auto px-4 sm:px-6">
        <div className="w-full border-y border-gray-200 py-12 md:py-16">
          <div className="grid grid-cols-1 md:grid-cols-3 text-center">
            {/* Outer Left: No side borders */}
            <div className="py-6 md:py-0 px-6 flex flex-col items-center">
              <div className="font-serif tracking-tight text-gray-900 text-5xl sm:text-6xl md:text-7xl font-normal mb-2">
                3 Feeds
              </div>
              <div className="font-sans text-gray-600 text-sm sm:text-base font-normal max-w-[240px]">
                Live startup discovery across RemoteOK, Wellfound, and Naukri
              </div>
            </div>

            {/* Middle: Strictly left and right borders */}
            <div className="py-6 md:py-0 px-6 border-y md:border-y-0 md:border-x border-gray-200 flex flex-col items-center">
              <div className="font-serif tracking-tight text-gray-900 text-5xl sm:text-6xl md:text-7xl font-normal mb-2">
                0 Claims
              </div>
              <div className="font-sans text-gray-600 text-sm sm:text-base font-normal max-w-[240px]">
                Unverified skills blocked by the Evidence Ledger &amp; validator
              </div>
            </div>

            {/* Outer Right: No side borders */}
            <div className="py-6 md:py-0 px-6 flex flex-col items-center">
              <div className="font-serif tracking-tight text-gray-900 text-5xl sm:text-6xl md:text-7xl font-normal mb-2">
                100%
              </div>
              <div className="font-sans text-gray-600 text-sm sm:text-base font-normal max-w-[240px]">
                Human-gated dispatch with dry-run, deduplication &amp; opt-out guards
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── 4. Humanized Emails Showcase ─────────────────────────────── */}
      <HumanizedEmailsSection />

      {/* ── 5. Three-Step Editorial Narrative ───────────────────────── */}
      <section className="py-20 md:py-32 text-center flex flex-col items-center max-w-screen-xl mx-auto px-4 sm:px-6">
        <div className="max-w-3xl flex flex-col items-center">
          <h2 className="font-serif tracking-tight text-gray-900 text-4xl sm:text-5xl font-normal mb-4">
            How intelligent discovery works.
          </h2>
          <p className="font-sans text-gray-600 text-base sm:text-lg max-w-xl mb-16 leading-relaxed">
            Three deliberate steps designed to eliminate spray-and-pray job applications forever.
          </p>

          <div className="space-y-16 w-full max-w-2xl">
            {/* Step 1 */}
            <div className="flex flex-col items-center text-center">
              <span className="text-3xl mb-4">☀️</span>
              <h3 className="font-serif tracking-tight text-gray-900 text-2xl sm:text-3xl font-normal mb-3">
                Live Discovery Across 3 Startup Feeds
              </h3>
              <p className="font-sans text-gray-600 text-base leading-relaxed">
                Our scrapers monitor RemoteOK, Wellfound, and Naukri in real time. Opportunities are parsed, deduplicated with SHA-256 fingerprints, and matched against your target roles with zero stale listings.
              </p>
            </div>

            {/* Step 2 */}
            <div className="flex flex-col items-center text-center">
              <span className="text-3xl mb-4">👻</span>
              <h3 className="font-serif tracking-tight text-gray-900 text-2xl sm:text-3xl font-normal mb-3">
                No More Ghosting: 100% Evidenced Tailoring
              </h3>
              <p className="font-sans text-gray-600 text-base leading-relaxed">
                Every resume bullet is rewritten against a verified Evidence Ledger. If a claim cannot be grounded in your actual past experience, the validator prevents it from appearing.
              </p>
            </div>

            {/* Step 3 */}
            <div className="flex flex-col items-center text-center">
              <span className="text-3xl mb-4">📅</span>
              <h3 className="font-serif tracking-tight text-gray-900 text-2xl sm:text-3xl font-normal mb-3">
                Direct Founder Inboxes & Human Review Gate
              </h3>
              <p className="font-sans text-gray-600 text-base leading-relaxed">
                Zero automated spam blasting. The human review gate gives you full editorial control over every generated draft before dispatch. Delivered directly via verified Gmail and SMTP channels.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ── 6. Bottom Call to Action Card ───────────────────────────── */}
      <section className="py-20 md:py-32 max-w-screen-xl mx-auto px-4 sm:px-6 w-full flex flex-col items-center text-center">
        <div className="w-full max-w-3xl bg-white border border-gray-100 shadow-[0_8px_30px_rgb(0,0,0,0.04)] rounded-3xl p-10 sm:p-14 flex flex-col items-center text-center">
          <span className="text-4xl mb-4">☀️</span>
          <h2 className="font-serif tracking-tight text-gray-900 text-3xl sm:text-4xl md:text-5xl font-normal mb-4">
            Ready to find your startup job?
          </h2>
          <p className="font-sans text-gray-600 text-base sm:text-lg max-w-lg mb-8 leading-relaxed">
            Launch your automated pipeline today. Find curated startup roles, approve tailored resumes, and connect directly with hiring founders.
          </p>
          <button
            type="button"
            onClick={() => {
              window.scrollTo({ top: 0, behavior: "smooth" });
              setTimeout(() => document.getElementById("search-query-input")?.focus({ preventScroll: true }), 400);
            }}
            className="bg-[#25D366] text-white rounded-full px-8 py-3.5 font-medium flex items-center gap-2 hover:scale-[1.02] transition-transform cursor-pointer"
          >
            Find me a startup job
          </button>
        </div>
      </section>

      {/* ── 7. The Footer Section (Dark Theme with Red Glow) ─────────── */}
      <Footer />
    </div>
  );
}
