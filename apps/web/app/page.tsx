"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Loader2, FileText, CheckCircle2, AlertCircle, X } from "lucide-react";
import { Footer } from "@/components/Footer";
import { HumanizedEmailsSection } from "@/components/HumanizedEmailsSection";
import { usePipeline } from "@/context/PipelineContext";

export default function LandingPage() {
  const { isSearching, searchStatus, startSearch } = usePipeline();
  const [query, setQuery] = useState("find machine learning intern roles in bangalore");
  const [sources, setSources] = useState<Record<string, boolean>>({
    remoteok: true,
    wellfound: true,
    naukri: true,
  });

  // ── Resume upload state ──────────────────────────────────────────────────
  const [resumeText, setResumeText] = useState<string>("");
  const [resumeSaved, setResumeSaved] = useState<boolean>(false);
  const [resumeSaving, setResumeSaving] = useState<boolean>(false);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [resumePreview, setResumePreview] = useState<string | null>(null);
  const [showResumeInput, setShowResumeInput] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const resumeDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Check if profile already has a resume on mount
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/pipeline/profile");
        if (res.ok) {
          const data = await res.json();
          if (data.has_resume) {
            setResumeSaved(true);
            setResumePreview(data.resume_preview || null);
          }
        }
      } catch {}
    })();
  }, []);

  // Save resume text to the backend profile
  const saveResume = useCallback(async (text: string) => {
    if (!text.trim() || text.trim().length < 50) return;
    setResumeSaving(true);
    setResumeError(null);
    try {
      const res = await fetch("/api/pipeline/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resume_text: text }),
      });
      if (res.ok) {
        setResumeSaved(true);
        setResumePreview(text.slice(0, 200) + (text.length > 200 ? "..." : ""));
        setShowResumeInput(false);
      } else {
        const errData = await res.json().catch(() => null);
        setResumeError(errData?.error?.message || "Failed to save resume.");
      }
    } catch (err) {
      setResumeError((err as Error).message);
    } finally {
      setResumeSaving(false);
    }
  }, []);

  // Handle file upload (plain text or PDF)
  const handleFileUpload = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setResumeError(null);

    if (file.type === "text/plain" || file.name.endsWith(".txt")) {
      const text = await file.text();
      setResumeText(text);
      saveResume(text);
    } else if (file.type === "application/pdf" || file.name.endsWith(".pdf")) {
      // For PDF files, read as text (basic extraction — works for text-based PDFs)
      try {
        const text = await file.text();
        // If the PDF text extraction yields mostly binary, show an error
        const printableRatio = text.replace(/[^\x20-\x7E\n\r\t]/g, "").length / text.length;
        if (printableRatio < 0.3) {
          setResumeError("PDF appears to be image-based. Please paste your resume text instead.");
          return;
        }
        setResumeText(text);
        saveResume(text);
      } catch {
        setResumeError("Could not read PDF. Please paste your resume text instead.");
      }
    } else {
      setResumeError("Please upload a .txt or .pdf file, or paste your resume text below.");
    }
    // Reset file input so the same file can be re-selected
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [saveResume]);

  // Debounced auto-save when user types in the textarea
  const handleResumeTextChange = useCallback((text: string) => {
    setResumeText(text);
    setResumeSaved(false);
    if (resumeDebounceRef.current) clearTimeout(resumeDebounceRef.current);
    if (text.trim().length >= 50) {
      resumeDebounceRef.current = setTimeout(() => saveResume(text), 1500);
    }
  }, [saveResume]);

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
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-sans font-medium border transition-colors cursor-pointer ${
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

            <div className="flex items-center gap-3 mt-2">
              {/* Resume Upload / Drop Area */}
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,.pdf"
                onChange={handleFileUpload}
                className="hidden"
                id="resume-file-input"
              />
              {resumeSaved && resumePreview ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowResumeInput(true)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-full bg-white/80 pr-3 pl-2 text-[13.5px] font-medium text-foreground/80 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.08)] backdrop-blur transition-colors hover:text-foreground disabled:opacity-70"
                  >
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    <span>Resume uploaded</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setResumeSaved(false);
                      setResumePreview(null);
                      setResumeText("");
                      setShowResumeInput(true);
                    }}
                    className="text-xs text-gray-500 hover:text-gray-900 underline underline-offset-4 cursor-pointer"
                  >
                    Change
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    if (showResumeInput) {
                      setShowResumeInput(false);
                    } else {
                      setShowResumeInput(true);
                    }
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full bg-white/80 pr-3 pl-2 text-[13.5px] font-medium text-foreground/80 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.08)] backdrop-blur transition-colors hover:text-foreground disabled:opacity-70"
                >
                  <FileText className="h-4 w-4 text-[#c2410c]" />
                  <span>Drop your resume</span>
                </button>
              )}

              <Link
                href="/shortlist"
                className="text-xs font-sans text-gray-600 hover:text-gray-900 underline underline-offset-4 transition-colors"
              >
                View Opportunity Shortlist & Select Roles to Tailor →
              </Link>
            </div>

            {/* Resume Text Input Area (expandable) */}
            {showResumeInput && (
              <div className="w-full max-w-2xl mt-4 rounded-2xl border border-gray-200 bg-white shadow-sm p-4 space-y-3 animate-in fade-in slide-in-from-top-2 duration-200">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <FileText className="h-4 w-4 text-[#c2410c]" />
                    <span className="text-sm font-semibold text-gray-900">Your Resume</span>
                    <span className="text-xs text-gray-500">(required for tailoring)</span>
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
                  Paste your resume text below or upload a file. This is essential — without your real resume, 
                  tailoring uses a generic fallback instead of your actual experience.
                </p>

                <textarea
                  className="w-full min-h-[160px] max-h-[400px] bg-gray-50 rounded-xl border border-gray-200 px-4 py-3 text-sm font-mono text-gray-800 placeholder-gray-400 focus:outline-none focus:border-gray-400 focus:ring-1 focus:ring-gray-300 resize-y"
                  placeholder={`Paste your full resume here...\n\nExample:\nJohn Doe | john@example.com\n\nSummary\nFull-stack engineer with 3 years experience building web applications...\n\nExperience\nSoftware Engineer — Acme Corp (2022-Present)\n• Built and maintained REST APIs serving 50K daily users...\n• Designed a CI/CD pipeline reducing deploy time by 40%...`}
                  value={resumeText}
                  onChange={(e) => handleResumeTextChange(e.target.value)}
                />

                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="text-xs font-medium text-gray-600 hover:text-gray-900 underline underline-offset-4 cursor-pointer"
                    >
                      Upload .txt or .pdf file instead
                    </button>
                    {resumeText.trim().length > 0 && resumeText.trim().length < 50 && (
                      <span className="text-xs text-amber-600 flex items-center gap-1">
                        <AlertCircle className="h-3 w-3" />
                        Too short — paste your full resume
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    {resumeSaving && (
                      <span className="text-xs text-gray-500 flex items-center gap-1">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        Saving...
                      </span>
                    )}
                    {resumeSaved && (
                      <span className="text-xs text-emerald-600 flex items-center gap-1">
                        <CheckCircle2 className="h-3 w-3" />
                        Saved
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={resumeSaving || resumeText.trim().length < 50}
                      onClick={() => saveResume(resumeText)}
                      className="px-4 py-1.5 rounded-full bg-gray-900 text-white text-xs font-medium hover:bg-gray-800 transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      Save Resume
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
          </form>

          {isSearching ? (
            <div className="mt-6 flex flex-col sm:flex-row items-center gap-3">
              <div className="px-4 py-2 rounded-full border border-blue-200 text-xs font-sans text-blue-700 bg-blue-50/90 shadow-xs flex items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
                <span>Searching live startup feeds across platforms...</span>
              </div>
              <Link
                href="/shortlist"
                className="px-4 py-2 rounded-full bg-gray-900 text-white text-xs font-sans font-medium hover:bg-gray-800 transition-colors"
              >
                Go to Shortlist →
              </Link>
            </div>
          ) : searchStatus && !searchStatus.includes("srch_") && !searchStatus.includes("src") ? (
            <div className="mt-6 flex flex-col sm:flex-row items-center gap-3">
              <div className="px-4 py-2 rounded-full border border-gray-200 text-xs font-sans text-gray-700 bg-white shadow-xs flex items-center gap-2">
                <span>✨</span>
                <span>{searchStatus}</span>
              </div>
              <Link
                href="/shortlist"
                className="px-4 py-2 rounded-full bg-gray-900 text-white text-xs font-sans font-medium hover:bg-gray-800 transition-colors"
              >
                Go to Shortlist →
              </Link>
            </div>
          ) : null}
        </div>
      </section>

      {/* ── 2. Floating Mockup & Warm Intro Chat Bubble ──────────── */}
      <section className="py-20 md:py-32 max-w-screen-xl mx-auto px-4 sm:px-6 flex flex-col items-center">
        <div className="w-full max-w-3xl bg-white border border-gray-100 shadow-[0_8px_30px_rgb(0,0,0,0.04)] rounded-3xl p-6 sm:p-10 flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-gray-100 pb-4">
            <div className="flex items-center gap-3">
              <span className="text-2xl">📅</span>
              <div className="text-left">
                <div className="font-semibold text-sm text-gray-900">Sarah Chen</div>
                <div className="text-xs font-sans text-gray-600">Founder & CEO • Stealth AI (YC W26)</div>
              </div>
            </div>
            <div className="text-xs font-sans text-gray-600 font-mono">Today, 10:42 AM</div>
          </div>

          <div className="text-left font-sans text-gray-600 text-sm sm:text-base leading-relaxed py-2">
            "Hey! Saw your tailored resume highlighting your distributed vector search work and low-latency pipeline engineering. It maps directly to what we're building. 📅 Are you open to a 20-minute chat this Thursday at 3 PM?"
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-4 border-t border-gray-100 text-xs font-sans text-gray-600">
            <span className="inline-flex items-center gap-1.5 font-medium text-gray-900">
              <span>☀️</span>
              Warm founder intro secured • 0 hallucinations
            </span>
            <span className="font-mono text-gray-600">Scheduled in 1.9 days</span>
          </div>
        </div>

        {/* Small Companion Bubble */}
        <div className="mt-6 self-center md:self-end bg-white border border-gray-100 shadow-[0_8px_30px_rgb(0,0,0,0.04)] rounded-full px-6 py-3 text-xs font-sans text-gray-600 flex items-center gap-2">
          <span>👻</span>
          <span>Ghosting rate dropped to <strong className="text-gray-900">0%</strong> with verifiable Evidence Ledgers</span>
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
