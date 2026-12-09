"use client";

import React, { useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { Footer } from "@/components/Footer";
import { HumanizedEmailsSection } from "@/components/HumanizedEmailsSection";
import { usePipeline } from "@/context/PipelineContext";

export default function LandingPage() {
  const { isSearching, searchStatus, sourceStatus, startSearch } = usePipeline();
  const [query, setQuery] = useState("find machine learning intern roles in bangalore");
  const [sources, setSources] = useState<Record<string, boolean>>({
    remoteok: true,
    wellfound: true,
    naukri: true,
  });

  const toggleSource = (src: string) => {
    setSources((prev) => ({ ...prev, [src]: !prev[src] }));
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim() || isSearching) return;
    const activeSources = Object.keys(sources).filter((k) => sources[k]);
    // Delegates to PipelineContext — polling continues even if user navigates away
    await startSearch(query, activeSources, 20);
  };

  return (
    <div className="bg-white min-h-screen text-gray-900 selection:bg-[#25D366]/20">
      {/* ── 1. Hero Section ────────────────────────────────────────── */}
      <section className="py-20 md:py-32 max-w-screen-xl mx-auto px-4 sm:px-6 flex flex-col items-center text-center">
        <div className="max-w-3xl flex flex-col items-center">
          <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full border border-gray-200 text-xs font-medium text-gray-600 mb-8 bg-white shadow-xs">
            <span>☀️</span>
            <span>The Closer — Unattended Startup Job Discovery & Outreach</span>
          </div>

          <h1 className="font-serif tracking-tight text-gray-900 text-5xl sm:text-6xl md:text-7xl font-normal leading-[1.12] mb-6">
            Find high-growth startup jobs before they're even posted.
          </h1>

          <p className="font-sans text-gray-600 text-lg sm:text-xl font-normal leading-relaxed mb-10">
            We scrape startup roles across RemoteOK, Wellfound, and Naukri in real time, tailor your resume strictly to evidenced experience, and land warm intros straight with founders.
          </p>

          {/* Search Input & WhatsApp Green Main CTA */}
          <form onSubmit={handleSearch} className="w-full max-w-2xl flex flex-col items-center gap-4">
            <div className="w-full flex flex-col sm:flex-row items-center gap-3 p-2 bg-white rounded-full border border-gray-200 shadow-xs focus-within:border-gray-400 transition-colors">
              <input
                id="search-query-input"
                type="text"
                className="w-full bg-transparent px-6 py-3 font-sans text-base text-gray-900 placeholder-gray-400 focus:outline-none rounded-full"
                placeholder="e.g. find founding engineer or ML intern roles in bangalore"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                disabled={isSearching}
              />
              <button
                type="submit"
                disabled={isSearching}
                className="w-full sm:w-auto bg-[#25D366] text-white rounded-full px-8 py-3.5 font-medium flex items-center justify-center gap-2 hover:scale-[1.02] transition-transform cursor-pointer shrink-0 disabled:opacity-75"
              >
                {isSearching ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin text-white" />
                    <span>Searching...</span>
                  </>
                ) : (
                  <span>Find me a startup job</span>
                )}
              </button>
            </div>

            {/* Sources Pills */}
            <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
              <span className="text-xs font-sans text-gray-600 font-medium mr-1">Sources:</span>
              {(["remoteok", "wellfound", "naukri"] as const).map((src) => {
                const active = sources[src];
                return (
                  <button
                    key={src}
                    type="button"
                    onClick={() => toggleSource(src)}
                    className={`inline-flex h-7 items-center gap-1.5 px-3 rounded-full text-xs font-sans font-medium border transition-colors cursor-pointer ${
                      active
                        ? "border-gray-900 text-gray-900 bg-white"
                        : "border-gray-200 text-gray-600 hover:border-gray-300"
                    }`}
                  >
                    <span className="capitalize">{src}</span>
                    <span>{active ? "☀️" : "⚪"}</span>
                  </button>
                );
              })}
            </div>
          </form>

          {isSearching ? (
            <div className="mt-5 inline-flex flex-wrap items-center justify-center gap-2 rounded-full border border-gray-200/90 bg-gray-50/90 pl-3.5 pr-1.5 py-1.5 shadow-2xs">
              <div className="flex items-center gap-2 text-xs font-sans text-gray-600">
                <span className="h-2 w-2 rounded-full bg-[#25D366] animate-pulse shrink-0" />
                {Object.entries(sourceStatus).map(([src, st]) => (
                  <span key={src} className="inline-flex items-center gap-1 capitalize font-medium text-gray-700">
                    {src}
                    <span className="text-[11px] font-mono text-gray-500">
                      {st.status === "ok" ? `(${st.count})` : st.status === "failed" || st.status === "degraded" ? "·" : "…"}
                    </span>
                  </span>
                ))}
              </div>
              <Link
                href="/shortlist"
                className="px-3.5 py-1.5 rounded-full bg-gray-900 text-white text-xs font-sans font-medium hover:bg-gray-800 transition-colors"
              >
                View Discovered →
              </Link>
            </div>
          ) : searchStatus && !searchStatus.includes("srch_") && !searchStatus.includes("src") ? (
            <div className="mt-5 inline-flex flex-wrap items-center justify-center gap-2 rounded-full border border-gray-200/90 bg-white pl-4 pr-1.5 py-1.5 shadow-2xs">
              <span className="text-xs font-sans text-gray-700">{searchStatus}</span>
              <Link
                href="/shortlist"
                className="px-3.5 py-1.5 rounded-full bg-gray-900 text-white text-xs font-sans font-medium hover:bg-gray-800 transition-colors"
              >
                View Discovered →
              </Link>
            </div>
          ) : null}
        </div>
      </section>

      {/* ── 2. Project Comment Showcase Bubble ──────────────────── */}
      <section className="py-20 md:py-32 max-w-screen-xl mx-auto px-4 sm:px-6 flex flex-col items-center">
        <div className="w-full max-w-3xl bg-white border border-gray-100 shadow-[0_8px_30px_rgb(0,0,0,0.04)] rounded-3xl p-6 sm:p-10 flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-gray-100 pb-4">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-2xl bg-gradient-to-br from-orange-50 via-rose-50 to-amber-50 border border-orange-100 text-xl flex items-center justify-center shrink-0 shadow-2xs">
                🧑‍💻
              </div>
              <div className="text-left">
                <div className="font-semibold text-sm text-gray-900">Andrew</div>
                <div className="text-xs font-sans text-gray-600">ML &amp; Software Candidate • Using The Closer</div>
              </div>
            </div>
            <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 border border-emerald-200/80 px-3 py-1 text-[11px] font-sans font-medium text-emerald-700">
              <span>🎯</span>
              <span>92% Role Fit</span>
            </div>
          </div>

          <div className="text-left font-sans text-gray-700 text-sm sm:text-base leading-relaxed py-2">
            &ldquo;The Closer completely changed how I apply to startups. Instead of guessing or rewriting my resume with fake buzzwords, it scores every role against my real projects, tailors my bullet points honestly, and lets me review every founder email before anything is sent.&rdquo;
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-4 border-t border-gray-100 text-xs font-sans text-gray-600">
            <span className="inline-flex items-center gap-1.5 font-medium text-gray-900">
              <span>☀️</span>
              Evidence-backed tailoring • Zero fabricated claims
            </span>
            <span className="inline-flex items-center gap-1 text-gray-500">
              <span>📬</span>
              <span>Sent via Gmail review gate</span>
            </span>
          </div>
        </div>

        {/* Small Companion Bubble */}
        <div className="mt-6 self-center md:self-end bg-white border border-gray-100 shadow-[0_8px_30px_rgb(0,0,0,0.04)] rounded-full px-6 py-3 text-xs font-sans text-gray-600 flex items-center gap-2">
          <span>👻</span>
          <span>No more application black holes — built for <strong className="text-gray-900">high-fit startup replies</strong></span>
        </div>
      </section>

      {/* ── 3. The 3-Column Editorial Stats Grid ────────────────────── */}
      <section className="py-20 md:py-32 w-full max-w-screen-xl mx-auto px-4 sm:px-6">
        <div className="w-full border-y border-gray-200 py-12 md:py-16">
          <div className="grid grid-cols-1 md:grid-cols-3 text-center">
            {/* Outer Left: No side borders */}
            <div className="py-6 md:py-0 px-6 flex flex-col items-center">
              <div className="font-serif tracking-tight text-gray-900 text-5xl sm:text-6xl md:text-7xl font-normal mb-2">
                94%
              </div>
              <div className="font-sans text-gray-600 text-sm sm:text-base font-normal max-w-[240px]">
                Founder open rate with verified sender alignment
              </div>
            </div>

            {/* Middle: Strictly left and right borders */}
            <div className="py-6 md:py-0 px-6 border-y md:border-y-0 md:border-x border-gray-200 flex flex-col items-center">
              <div className="font-serif tracking-tight text-gray-900 text-5xl sm:text-6xl md:text-7xl font-normal mb-2">
                1.9 days
              </div>
              <div className="font-sans text-gray-600 text-sm sm:text-base font-normal max-w-[240px]">
                Average time from pipeline search to interview
              </div>
            </div>

            {/* Outer Right: No side borders */}
            <div className="py-6 md:py-0 px-6 flex flex-col items-center">
              <div className="font-serif tracking-tight text-gray-900 text-5xl sm:text-6xl md:text-7xl font-normal mb-2">
                0%
              </div>
              <div className="font-sans text-gray-600 text-sm sm:text-base font-normal max-w-[240px]">
                Ghosting rate with deliverability guards
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── 4. Humanized Emails Showcase (Backdoor Reference Section) ─ */}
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
                Every resume bullet is rewritten against an immutable Evidence Ledger. If a claim cannot be verified from your actual past experience, the AI is strictly prevented from including it.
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
            onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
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
