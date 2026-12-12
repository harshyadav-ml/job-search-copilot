"use client";

import React, { useState, useEffect } from "react";
import {
  Trash2,
  ChevronDown,
  Paperclip,
  Link2,
  Smile,
  Image as ImageIcon,
  Lock,
  PenTool,
  MoreVertical,
  Minus,
  Maximize2,
  X,
  Triangle,
  Pause,
  Play,
  ShieldCheck,
} from "lucide-react";

type Stage = "ai" | "critique_intro" | "critique_full" | "closer";

export function HumanizedEmailsSection() {
  const [stage, setStage] = useState<Stage>("closer");
  const [isPaused, setIsPaused] = useState<boolean>(false);

  useEffect(() => {
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    if (isPaused) return;
    const timings: Record<Stage, number> = {
      closer: 5400,
      ai: 2600,
      critique_intro: 600,
      critique_full: 2600,
    };

    const timer = setTimeout(() => {
      setStage((current) => {
        if (current === "closer") return "ai";
        if (current === "ai") return "critique_intro";
        if (current === "critique_intro") return "critique_full";
        return "closer";
      });
    }, timings[stage]);

    return () => clearTimeout(timer);
  }, [stage, isPaused]);

  const isCloser = stage === "closer";
  const isCritique = stage === "critique_intro" || stage === "critique_full";
  const showCritiqueCallouts = stage === "critique_full";

  return (
    <section className="relative w-full bg-[#0b0b0c] text-white py-20 sm:py-28 overflow-hidden">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 flex flex-col items-center text-center">
        {/* ── 1. Heading with exact red marker strikethrough ── */}
        <h2 className="font-serif tracking-tight text-white text-4xl sm:text-5xl md:text-6xl font-normal mb-8">
          <span>Humanized emails. </span>
          <span className="relative inline-block text-[#71717a] font-serif">
            Not AI slop.
            {/* Hand-drawn red curved strikethrough line */}
            <svg
              className="absolute -left-2 -right-2 top-1/2 -translate-y-1/2 w-[calc(100%+16px)] h-5 pointer-events-none text-[#ff5252]"
              viewBox="0 0 100 16"
              fill="none"
              preserveAspectRatio="none"
            >
              <path
                d="M2 9 C 24 14, 76 4, 98 8"
                stroke="currentColor"
                strokeWidth="3.2"
                strokeLinecap="round"
              />
            </svg>
          </span>
        </h2>

        {/* ── 2. Interactive Stage Switcher & Status Indicator ── */}
        <div className="flex flex-wrap items-center justify-center gap-2 mb-6" aria-live="polite">
          {(
            [
              { id: "closer", label: "How The Closer writes it", activeDot: "bg-[#22c55e]", activeText: "text-[#22c55e]" },
              { id: "ai", label: "Typical AI cold email", activeDot: "bg-[#9ca3af]", activeText: "text-white" },
              { id: "critique_full", label: "Why founders skip it", activeDot: "bg-[#ef4444]", activeText: "text-[#ef4444]" },
            ] as const
          ).map((item) => {
            const active =
              item.id === "critique_full"
                ? isCritique
                : stage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setStage(item.id);
                  setIsPaused(true);
                }}
                className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-sans transition-all cursor-pointer ${active
                  ? `border-white/25 bg-white/10 font-medium ${item.activeText}`
                  : "border-white/10 bg-transparent text-zinc-400 hover:border-white/20 hover:text-zinc-200"
                  }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${active ? item.activeDot : "bg-zinc-600"}`} />
                <span>{item.label}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setIsPaused((p) => !p)}
            aria-label={isPaused ? "Resume preview animation" : "Pause preview animation"}
            title={isPaused ? "Resume auto-play" : "Pause auto-play"}
            className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-white/10 text-zinc-400 hover:border-white/25 hover:text-white transition-colors cursor-pointer"
          >
            {isPaused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
          </button>
        </div>

        {/* ── 3. Gmail Composer Mockup Card ────────────────────── */}
        <div className="w-full max-w-[660px] bg-white text-zinc-800 rounded-2xl shadow-[0_25px_60px_-15px_rgba(0,0,0,0.6)] border border-zinc-200/20 overflow-hidden text-left relative">
          {/* Top Window Bar (Decorative preview chrome) */}
          <div aria-hidden="true" className="flex items-center justify-between px-4 py-2.5 bg-neutral-50/90 border-b border-zinc-100 text-xs select-none pointer-events-none">
            <span className="font-medium text-zinc-700 text-xs sm:text-sm">New Message</span>
            <div className="flex items-center gap-3 text-zinc-400">
              <Minus className="w-3.5 h-3.5" />
              <Maximize2 className="w-3 h-3" />
              <X className="w-3.5 h-3.5" />
            </div>
          </div>

          {/* "To" Line */}
          <div className="flex items-center justify-between px-5 py-2.5 border-b border-zinc-100 text-xs sm:text-sm">
            <div className="flex items-center gap-2">
              <span className="text-zinc-400 text-xs">To</span>
              <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border border-purple-200 bg-white text-zinc-700 text-xs font-medium shadow-2xs">
                <span className="w-4 h-4 rounded-full bg-[#8b5cf6] text-white text-[10px] flex items-center justify-center font-bold">
                  F
                </span>
                <span>Founder at PostHog</span>
              </div>
            </div>
            <span className="text-zinc-400 text-xs font-sans">Cc Bcc</span>
          </div>

          {/* Subject Line */}
          <div className="px-5 py-3 border-b border-zinc-100 text-[13px] sm:text-sm relative min-h-[48px] flex items-center">
            {isCloser ? (
              <div className="flex items-center flex-wrap gap-2 w-full transition-opacity duration-300">
                <span className="text-zinc-800">
                  product engineer at{" "}
                  <span className="bg-[#dcfce7] text-[#15803d] px-1 py-0.5 rounded font-medium">
                    posthog
                  </span>
                </span>

                {/* Blue Annotation Badge + Curly Vector */}
                <span className="inline-flex items-center gap-1 text-[11px] font-sans text-blue-700 transition-opacity duration-300">
                  <svg className="w-7 h-4 text-blue-500 shrink-0" viewBox="0 0 28 16" fill="none">
                    <path
                      d="M2 12 C 10 15, 18 13, 26 6"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                    />
                    <path
                      d="M2 12 L 6 10 M 2 12 L 5 15"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                    />
                  </svg>
                  <span className="bg-[#dbeafe] text-[#1e40af] font-medium px-2.5 py-0.5 rounded-full shadow-2xs">
                    Role + company
                  </span>
                </span>
              </div>
            ) : (
              <div className="flex items-center flex-wrap gap-2 w-full transition-opacity duration-300">
                <span
                  className={`transition-all duration-300 ${isCritique
                    ? "bg-[#fee2e2] text-[#b91c1c] line-through decoration-[#ef4444] decoration-2 px-1 py-0.5 rounded font-medium"
                    : "text-zinc-800"
                    }`}
                >
                  Exploring Synergies
                </span>

                {/* Yellow Annotation Badge for Critique */}
                {showCritiqueCallouts && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-sans text-amber-800 transition-opacity duration-300 animate-fadeIn">
                    <svg className="w-7 h-4 text-amber-500 shrink-0" viewBox="0 0 28 16" fill="none">
                      <path
                        d="M2 12 C 10 15, 18 13, 26 6"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                      />
                      <path
                        d="M2 12 L 6 10 M 2 12 L 5 15"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                      />
                    </svg>
                    <span className="bg-[#fef08a] text-[#854d0e] font-medium px-2.5 py-0.5 rounded-full shadow-2xs">
                      Vague, reads like spam
                    </span>
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Email Body Area */}
          <div className="p-5 sm:p-6 text-[13px] sm:text-sm leading-relaxed min-h-[410px] sm:min-h-[375px] transition-all">
            {isCloser ? (
              /* ── HOW THE CLOSER WRITES IT ─────────────────────── */
              <div className="space-y-4 text-zinc-700 transition-opacity duration-300">
                <p>Hey,</p>

                <div>
                  <p>
                    I&apos;ve used PostHog on my side project for about a year, mostly{" "}
                    <span className="bg-[#dcfce7] text-[#15803d] px-1 py-0.5 rounded font-medium">
                      feature flags and session replay
                    </span>
                    . I got tired of checking flag changes by hand, so I wrote{" "}
                    <span className="bg-[#dcfce7] text-[#15803d] px-1 py-0.5 rounded font-medium">
                      a 40 line script that posts them to Slack.
                    </span>
                  </p>
                  {/* Blue Annotation: Actually uses the product */}
                  <div className="flex justify-end mt-1">
                    <span className="inline-flex items-center gap-1 text-[11px] font-sans text-blue-700">
                      <svg className="w-6 h-3.5 text-blue-500 shrink-0" viewBox="0 0 24 14" fill="none">
                        <path
                          d="M22 10 C 16 13, 8 11, 2 4"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                        />
                        <path
                          d="M2 4 L 6 3 M 2 4 L 4 8"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                        />
                      </svg>
                      <span className="bg-[#dbeafe] text-[#1e40af] font-medium px-2.5 py-0.5 rounded-full shadow-2xs">
                        Actually uses the product
                      </span>
                    </span>
                  </div>
                </div>

                <div>
                  <p>
                    Day job: I&apos;m one of four engineers at a seed stage fintech. Last quarter I rebuilt our onboarding,
                    design to backend to tracking (in PostHog, obviously), and{" "}
                    <span className="bg-[#dcfce7] text-[#15803d] px-1 py-0.5 rounded font-medium">
                      activation went from 31% to 48%.
                    </span>
                  </p>
                  {/* Blue Annotation: Real numbers */}
                  <div className="flex justify-end mt-1">
                    <span className="inline-flex items-center gap-1 text-[11px] font-sans text-blue-700">
                      <svg className="w-6 h-3.5 text-blue-500 shrink-0" viewBox="0 0 24 14" fill="none">
                        <path
                          d="M22 10 C 16 13, 8 11, 2 4"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                        />
                        <path
                          d="M2 4 L 6 3 M 2 4 L 4 8"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                        />
                      </svg>
                      <span className="bg-[#dbeafe] text-[#1e40af] font-medium px-2.5 py-0.5 rounded-full shadow-2xs">
                        Real numbers
                      </span>
                    </span>
                  </div>
                </div>

                <div>
                  <p>
                    I&apos;d love to do that kind of work on your product engineering team.{" "}
                    <span className="bg-[#dcfce7] text-[#15803d] px-1 py-0.5 rounded font-medium">
                      Could we grab 15 minutes next week?
                    </span>
                  </p>
                  {/* Blue Annotation: One easy ask */}
                  <div className="flex justify-end mt-1">
                    <span className="inline-flex items-center gap-1 text-[11px] font-sans text-blue-700">
                      <svg className="w-6 h-3.5 text-blue-500 shrink-0" viewBox="0 0 24 14" fill="none">
                        <path
                          d="M22 10 C 16 13, 8 11, 2 4"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                        />
                        <path
                          d="M2 4 L 6 3 M 2 4 L 4 8"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                        />
                      </svg>
                      <span className="bg-[#dbeafe] text-[#1e40af] font-medium px-2.5 py-0.5 rounded-full shadow-2xs">
                        One easy ask
                      </span>
                    </span>
                  </div>
                </div>

                <p className="pt-2">Jake</p>
              </div>
            ) : (
              /* ── AI COLD EMAIL / WHY FOUNDERS SKIP IT ─────────── */
              <div className="space-y-4 text-zinc-700 transition-opacity duration-300">
                <p>Hey,</p>

                <div>
                  <p>
                    I hope this email finds you well. I am reaching out to express my{" "}
                    <span
                      className={`transition-all duration-300 ${isCritique
                        ? "bg-[#fee2e2] text-[#b91c1c] line-through decoration-[#ef4444] decoration-2 px-1 py-0.5 rounded font-medium"
                        : ""
                        }`}
                    >
                      keen interest in your innovative company
                    </span>
                    , as your{" "}
                    <span
                      className={`transition-all duration-300 ${isCritique
                        ? "bg-[#fee2e2] text-[#b91c1c] line-through decoration-[#ef4444] decoration-2 px-1 py-0.5 rounded font-medium"
                        : ""
                        }`}
                    >
                      commitment to excellence
                    </span>{" "}
                    truly resonates with me and{" "}
                    <span
                      className={`transition-all duration-300 ${isCritique
                        ? "bg-[#fee2e2] text-[#b91c1c] line-through decoration-[#ef4444] decoration-2 px-1 py-0.5 rounded font-medium"
                        : ""
                        }`}
                    >
                      aligns with my values
                    </span>
                    .
                  </p>
                  {showCritiqueCallouts && (
                    <div className="flex justify-end mt-1 animate-fadeIn">
                      <span className="inline-flex items-center gap-1 text-[11px] font-sans text-amber-800">
                        <svg className="w-6 h-3.5 text-amber-500 shrink-0" viewBox="0 0 24 14" fill="none">
                          <path
                            d="M22 10 C 16 13, 8 11, 2 4"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                          />
                          <path
                            d="M2 4 L 6 3 M 2 4 L 4 8"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                          />
                        </svg>
                        <span className="bg-[#fef08a] text-[#854d0e] font-medium px-2.5 py-0.5 rounded-full shadow-2xs">
                          Could be any company
                        </span>
                      </span>
                    </div>
                  )}
                </div>

                <div>
                  <p>
                    As a{" "}
                    <span
                      className={`transition-all duration-300 ${isCritique
                        ? "bg-[#fee2e2] text-[#b91c1c] line-through decoration-[#ef4444] decoration-2 px-1 py-0.5 rounded font-medium"
                        : ""
                        }`}
                    >
                      passionate, results-driven engineer
                    </span>
                    , I have a{" "}
                    <span
                      className={`transition-all duration-300 ${isCritique
                        ? "bg-[#fee2e2] text-[#b91c1c] line-through decoration-[#ef4444] decoration-2 px-1 py-0.5 rounded font-medium"
                        : ""
                        }`}
                    >
                      proven track record
                    </span>{" "}
                    of delivering high-quality solutions and I{" "}
                    <span
                      className={`transition-all duration-300 ${isCritique
                        ? "bg-[#fee2e2] text-[#b91c1c] line-through decoration-[#ef4444] decoration-2 px-1 py-0.5 rounded font-medium"
                        : ""
                        }`}
                    >
                      thrive in fast-paced environments
                    </span>
                    . I am also a quick learner who{" "}
                    <span
                      className={`transition-all duration-300 ${isCritique
                        ? "bg-[#fee2e2] text-[#b91c1c] line-through decoration-[#ef4444] decoration-2 px-1 py-0.5 rounded font-medium"
                        : ""
                        }`}
                    >
                      brings a lot to the table
                    </span>
                    .
                  </p>
                  {showCritiqueCallouts && (
                    <div className="flex justify-end mt-1 animate-fadeIn">
                      <span className="inline-flex items-center gap-1 text-[11px] font-sans text-amber-800">
                        <svg className="w-6 h-3.5 text-amber-500 shrink-0" viewBox="0 0 24 14" fill="none">
                          <path
                            d="M22 10 C 16 13, 8 11, 2 4"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                          />
                          <path
                            d="M2 4 L 6 3 M 2 4 L 4 8"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                          />
                        </svg>
                        <span className="bg-[#fef08a] text-[#854d0e] font-medium px-2.5 py-0.5 rounded-full shadow-2xs">
                          Buzzwords, no proof
                        </span>
                      </span>
                    </div>
                  )}
                </div>

                <div>
                  <p>
                    I believe I would be{" "}
                    <span
                      className={`transition-all duration-300 ${isCritique
                        ? "bg-[#fee2e2] text-[#b91c1c] line-through decoration-[#ef4444] decoration-2 px-1 py-0.5 rounded font-medium"
                        : ""
                        }`}
                    >
                      a great cultural fit
                    </span>{" "}
                    and I would{" "}
                    <span
                      className={`transition-all duration-300 ${isCritique
                        ? "bg-[#fee2e2] text-[#b91c1c] line-through decoration-[#ef4444] decoration-2 px-1 py-0.5 rounded font-medium"
                        : ""
                        }`}
                    >
                      welcome the opportunity to connect
                    </span>{" "}
                    at{" "}
                    <span
                      className={`transition-all duration-300 ${isCritique
                        ? "bg-[#fee2e2] text-[#b91c1c] line-through decoration-[#ef4444] decoration-2 px-1 py-0.5 rounded font-medium"
                        : ""
                        }`}
                    >
                      your earliest convenience
                    </span>
                    .
                  </p>
                  {showCritiqueCallouts && (
                    <div className="flex justify-end mt-1 animate-fadeIn">
                      <span className="inline-flex items-center gap-1 text-[11px] font-sans text-amber-800">
                        <svg className="w-6 h-3.5 text-amber-500 shrink-0" viewBox="0 0 24 14" fill="none">
                          <path
                            d="M22 10 C 16 13, 8 11, 2 4"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                          />
                          <path
                            d="M2 4 L 6 3 M 2 4 L 4 8"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                          />
                        </svg>
                        <span className="bg-[#fef08a] text-[#854d0e] font-medium px-2.5 py-0.5 rounded-full shadow-2xs">
                          Long, vague ask
                        </span>
                      </span>
                    </div>
                  )}
                </div>

                <p className="pt-2">Jake</p>
              </div>
            )}
          </div>

          {/* Bottom Toolbar (Decorative preview chrome) */}
          <div aria-hidden="true" className="flex items-center justify-between px-4 sm:px-6 py-3 border-t border-zinc-100 bg-neutral-50/70 select-none pointer-events-none">
            <div className="flex items-center gap-3 sm:gap-4">
              <div className="bg-[#1a73e8] text-white px-4 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 shadow-xs">
                <span>Send</span>
                <ChevronDown className="w-3.5 h-3.5" />
              </div>

              <div className="hidden sm:flex items-center gap-3 text-zinc-400">
                <span className="font-serif text-sm font-bold text-zinc-600">Aa</span>
                <Paperclip className="w-4 h-4" />
                <Link2 className="w-4 h-4" />
                <Smile className="w-4 h-4" />
                <Triangle className="w-4 h-4" />
                <ImageIcon className="w-4 h-4" />
                <Lock className="w-4 h-4" />
                <PenTool className="w-4 h-4" />
                <MoreVertical className="w-4 h-4" />
              </div>
            </div>

            <div className="text-zinc-400">
              <Trash2 className="w-4 h-4" />
            </div>
          </div>
        </div>

        {/* ── 4. Bottom 3 Trust Badges ── */}
        <div className="flex flex-col sm:flex-row items-center justify-center gap-6 sm:gap-10 mt-12 text-xs sm:text-sm text-zinc-400">
          <div className="flex items-center gap-2">
            <svg
              className="w-4 h-4 text-zinc-400 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4" />
            </svg>
            <span>Sent from your own Gmail, so replies come to you.</span>
          </div>

          <div className="flex items-center gap-2">
            <svg
              className="w-4 h-4 text-zinc-400 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="16" y1="13" x2="8" y2="13" />
              <line x1="16" y1="17" x2="8" y2="17" />
              <polyline points="10 9 9 9 8 9" />
            </svg>
            <span>Nothing goes out until you say send.</span>
          </div>

          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-zinc-400 shrink-0" />
            <span>Full audit trail &amp; opt-out guardrails.</span>
          </div>
        </div>
      </div>
    </section>
  );
}
