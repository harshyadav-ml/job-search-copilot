"use client";

import React from "react";
import Link from "next/link";
import Image from "next/image";

// ── Tunable Lighting & Shadow CSS Variables ──────────────────────────────────
// Edit these values to adjust glow intensity, spread, shadow length and blur
const FOOTER_STYLE_VARS = {
  "--glow-halo-radius": "220px",
  "--glow-halo-color": "rgba(255, 45, 45, 0.5)",
  "--glow-ambient-width": "1100px",
  "--glow-ambient-height": "700px",
  "--glow-ambient-color": "rgba(160, 25, 30, 0.35)",
  "--shadow-opacity": "0.55",
  "--shadow-length": "46px",
  "--shadow-blur": "10px",
} as React.CSSProperties;

interface LetterConfig {
  char: string;
  offsetX: string; // Lateral shadow stretch away from ghost
  skew: string; // Angle skew radiating away from ghost
  highlightColor: string; // Specular top edge highlight (brighter near ghost, dimmer at sides)
}

// "The" (left of ghost): shadows cast down-left, highlights soften toward 'T'
const WORD_LETTERS_THE: LetterConfig[] = [
  { char: "T", offsetX: "-32px", skew: "14deg", highlightColor: "rgba(255, 195, 190, 0.22)" },
  { char: "h", offsetX: "-22px", skew: "10deg", highlightColor: "rgba(255, 205, 200, 0.35)" },
  { char: "e", offsetX: "-10px", skew: "5deg", highlightColor: "rgba(255, 225, 220, 0.60)" },
];

// "Closer": 'Cl' in center directly beneath ghost catches brightest highlight; 'oser' stretches right
const WORD_LETTERS_CLOSER: LetterConfig[] = [
  { char: "C", offsetX: "-3px", skew: "-1deg", highlightColor: "rgba(255, 240, 235, 0.82)" },
  { char: "l", offsetX: "3px", skew: "1deg", highlightColor: "rgba(255, 240, 235, 0.82)" },
  { char: "o", offsetX: "12px", skew: "-5deg", highlightColor: "rgba(255, 225, 220, 0.60)" },
  { char: "s", offsetX: "20px", skew: "-9deg", highlightColor: "rgba(255, 215, 210, 0.42)" },
  { char: "e", offsetX: "28px", skew: "-12deg", highlightColor: "rgba(255, 205, 200, 0.32)" },
  { char: "r", offsetX: "36px", skew: "-15deg", highlightColor: "rgba(255, 195, 190, 0.22)" },
];

export function Footer() {
  return (
    <footer
      className="relative overflow-hidden bg-[#0b0b0c] text-[#f5f5f7]"
      style={FOOTER_STYLE_VARS}
    >
      {/* ── Keyframes for subtle breathing & ghost swaying (respects prefers-reduced-motion) ── */}
      <style dangerouslySetInnerHTML={{ __html: `
        @keyframes glow-breathe {
          0%, 100% { opacity: 0.85; }
          50% { opacity: 1; }
        }
        @keyframes ghost-sway {
          0%, 100% { transform: translateX(-2px) rotate(-0.75deg); }
          50% { transform: translateX(2px) rotate(0.75deg); }
        }
        .animate-glow-breathe {
          animation: glow-breathe 4s ease-in-out infinite;
        }
        .animate-ghost-sway {
          animation: ghost-sway 4s ease-in-out infinite;
          transform-origin: 50% -80px;
        }
        @media (prefers-reduced-motion: reduce) {
          .animate-glow-breathe,
          .animate-ghost-sway {
            animation: none !important;
          }
        }
      `}} />

      {/* ── 1. Ghost as the Only Light Source ─────────────────────────────────── */}

      {/* 1A. Wide ambient glow centered on ghost, reaching down behind the letters */}
      <div
        aria-hidden="true"
        className="absolute left-1/2 -translate-x-1/2 top-[48%] pointer-events-none -z-20 animate-glow-breathe"
        style={{
          width: "var(--glow-ambient-width, 1100px)",
          height: "var(--glow-ambient-height, 700px)",
          background:
            "radial-gradient(ellipse at center, var(--glow-ambient-color, rgba(160, 25, 30, 0.35)) 0%, rgba(160, 25, 30, 0.15) 45%, transparent 72%)",
        }}
      />

      {/* 1B. Soft edge vignette so far left and right edges fade to near-black */}
      <div
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none -z-10 bg-[linear-gradient(90deg,#0b0b0c_0%,transparent_15%,transparent_85%,#0b0b0c_100%)]"
      />

      {/* ── 2. Top Content: Tagline Headline & 5-Column Directory Grid ─────────── */}
      <div className="max-w-6xl mx-auto px-6 pt-20 pb-12 relative z-10">
        <h2 className="font-serif text-3xl sm:text-4xl text-[#f5f5f7] max-w-lg font-normal leading-[1.2] mb-14 tracking-tight">
          Skip the pile. The Closer writes to startup founders for you.
        </h2>

        {/* 5-Column Navigation Grid */}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-8 lg:gap-10 pb-10">
          {/* Column 1: Product */}
          <div>
            <h4 className="text-[13px] text-white/40 mb-4 font-mono font-medium uppercase tracking-wider">
              Product
            </h4>
            <ul className="space-y-1 text-[14px] text-white/70">
              <li>
                <Link href="/" className="hover:text-white transition-colors block py-1">
                  How it works
                </Link>
              </li>
              <li>
                <Link href="/shortlist" className="hover:text-white transition-colors block py-1">
                  Search Engine
                </Link>
              </li>
              <li>
                <Link href="/jobs" className="hover:text-white transition-colors block py-1">
                  Review Inbox
                </Link>
              </li>
              <li>
                <Link href="/timeline" className="hover:text-white transition-colors block py-1">
                  Audit Timeline
                </Link>
              </li>
              <li>
                <Link href="/shortlist" className="hover:text-white transition-colors block py-1">
                  Free hiring list
                </Link>
              </li>
              <li>
                <Link href="/jobs" className="hover:text-white transition-colors block py-1">
                  Partner program
                </Link>
              </li>
            </ul>
          </div>

          {/* Column 2: Job board alternatives */}
          <div>
            <h4 className="text-[13px] text-white/40 mb-4 font-mono font-medium uppercase tracking-wider">
              Job board alternatives
            </h4>
            <ul className="space-y-1 text-[14px] text-white/70">
              <li>
                <a
                  href="https://wellfound.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-white transition-colors block py-1"
                >
                  Wellfound
                </a>
              </li>
              <li>
                <a
                  href="https://linkedin.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-white transition-colors block py-1"
                >
                  LinkedIn Premium
                </a>
              </li>
              <li>
                <a
                  href="https://naukri.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-white transition-colors block py-1"
                >
                  Naukri
                </a>
              </li>
              <li>
                <a
                  href="https://ycombinator.com/jobs"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-white transition-colors block py-1"
                >
                  YC Work at a Startup
                </a>
              </li>
              <li>
                <a
                  href="https://remoteok.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-white transition-colors block py-1"
                >
                  Remote OK
                </a>
              </li>
              <li>
                <a
                  href="https://cutshort.io"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-white transition-colors block py-1"
                >
                  Cutshort
                </a>
              </li>
            </ul>
          </div>

          {/* Column 3: Tool alternatives */}
          <div>
            <h4 className="text-[13px] text-white/40 mb-4 font-mono font-medium uppercase tracking-wider">
              Tool alternatives
            </h4>
            <ul className="space-y-1 text-[14px] text-white/70">
              <li>
                <a
                  href="https://lazyapply.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-white transition-colors block py-1"
                >
                  LazyApply
                </a>
              </li>
              <li>
                <a
                  href="https://simplify.jobs"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-white transition-colors block py-1"
                >
                  Simplify
                </a>
              </li>
              <li>
                <a
                  href="https://jobright.ai"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-white transition-colors block py-1"
                >
                  Jobright
                </a>
              </li>
              <li>
                <a
                  href="https://apollo.io"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-white transition-colors block py-1"
                >
                  Apollo
                </a>
              </li>
              <li>
                <a
                  href="https://hunter.io"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-white transition-colors block py-1"
                >
                  Hunter.io
                </a>
              </li>
              <li>
                <a
                  href="https://tealhq.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-white transition-colors block py-1"
                >
                  Teal
                </a>
              </li>
            </ul>
          </div>

          {/* Column 4: Best of */}
          <div>
            <h4 className="text-[13px] text-white/40 mb-4 font-mono font-medium uppercase tracking-wider">
              Best of
            </h4>
            <ul className="space-y-1 text-[14px] text-white/70">
              <li>
                <Link href="/shortlist" className="hover:text-white transition-colors block py-1">
                  AI job search tools
                </Link>
              </li>
              <li>
                <Link href="/jobs" className="hover:text-white transition-colors block py-1">
                  AI tools for startup jobs
                </Link>
              </li>
              <li>
                <Link href="/jobs" className="hover:text-white transition-colors block py-1">
                  Cold email tools
                </Link>
              </li>
              <li>
                <Link href="/" className="hover:text-white transition-colors block py-1">
                  Startup job sites
                </Link>
              </li>
              <li>
                <Link href="/" className="hover:text-white transition-colors block py-1">
                  Startup job sites in India
                </Link>
              </li>
              <li>
                <span className="text-[13px] text-white/40 block pt-1 select-none">
                  All lists &#10132;
                </span>
              </li>
            </ul>
          </div>

          {/* Column 5: Company */}
          <div>
            <h4 className="text-[13px] text-white/40 mb-4 font-mono font-medium uppercase tracking-wider">
              Company
            </h4>
            <ul className="space-y-1 text-[14px] text-white/70">
              <li>
                <Link href="/timeline" className="hover:text-white transition-colors block py-1">
                  Research
                </Link>
              </li>
              <li>
                <Link href="/timeline" className="hover:text-white transition-colors block py-1">
                  Blog
                </Link>
              </li>
              <li>
                <Link href="/timeline" className="hover:text-white transition-colors block py-1">
                  Changelog
                </Link>
              </li>
              <li>
                <Link href="/timeline" className="hover:text-white transition-colors block py-1">
                  Mission
                </Link>
              </li>
              <li>
                <Link href="/timeline" className="hover:text-white transition-colors block py-1">
                  Team
                </Link>
              </li>
            </ul>
          </div>
        </div>
      </div>

      {/* ── 3. Centerpiece: Suspended Thread + Ghost Light Source ──────────────── */}
      <div className="flex flex-col items-center relative z-20 pt-4">
        <span
          className="text-[13px] font-sans tracking-wide select-none cursor-pointer hover:opacity-90 transition-opacity"
          style={{ color: "#c8b898" }}
        >
          All comparisons &#10132;
        </span>

        {/* 1px Vertical Gradient Thread */}
        <div className="w-[1px] h-20 bg-gradient-to-b from-white/35 via-white/15 to-transparent mx-auto mt-2"></div>

        {/* Ghost Light Source (Sways 2px on its string) */}
        <div className="relative flex items-center justify-center mt-1 animate-ghost-sway">
          {/* Radial-gradient halo: ~220px radius from rgba(255, 45, 45, 0.5) to transparent */}
          <div
            aria-hidden="true"
            className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none -z-10 rounded-full animate-glow-breathe"
            style={{
              width: "calc(var(--glow-halo-radius, 220px) * 2)",
              height: "calc(var(--glow-halo-radius, 220px) * 2)",
              background:
                "radial-gradient(circle at center, var(--glow-halo-color, rgba(255, 45, 45, 0.5)) 0%, rgba(255, 45, 45, 0.22) 40%, transparent 70%)",
            }}
          />

          {/* 3D Ghost Mascot */}
          <Image
            src="/images/logo-icon.png"
            alt="The Closer"
            width={60}
            height={60}
            draggable={false}
            className="relative z-20 w-[60px] h-[60px] drop-shadow-[0_0_18px_rgba(255,50,50,0.6)] select-none"
          />
        </div>
      </div>

      {/* ── 4. Wordmark: Lit From Above with Soft Cast Shadows (Rays) ─────────── */}
      <div
        className="relative pt-3 pb-16 select-none flex justify-center -mt-2 overflow-visible"
        style={{ fontSize: "clamp(46px, 13.5vw, 190px)" }}
        aria-label="The Closer"
      >
        <div
          className="relative flex items-baseline justify-center font-serif font-bold leading-[0.92] tracking-[-0.04em] whitespace-nowrap overflow-visible"
          aria-hidden="true"
        >
          {/* Word: "The" */}
          <div className="flex items-baseline">
            {WORD_LETTERS_THE.map((item, idx) => (
              <span key={`the-${idx}`} className="relative inline-block overflow-visible">
                {/* Soft Ray Shadow: Duplicated in black at 55% opacity, offset & stretched away from ghost with blur & gradient mask */}
                <span
                  aria-hidden="true"
                  className="absolute inset-0 select-none pointer-events-none text-black font-serif font-bold"
                  style={{
                    color: "#000000",
                    opacity: "var(--shadow-opacity, 0.55)",
                    filter: "blur(var(--shadow-blur, 10px))",
                    transformOrigin: "50% -120px",
                    transform: `translate(${item.offsetX}, var(--shadow-length, 46px)) scale(1.08, 1.42) skewX(${item.skew})`,
                    WebkitMaskImage:
                      "linear-gradient(to bottom, rgba(0,0,0,1) 0%, rgba(0,0,0,0.65) 45%, rgba(0,0,0,0) 100%)",
                    maskImage:
                      "linear-gradient(to bottom, rgba(0,0,0,1) 0%, rgba(0,0,0,0.65) 45%, rgba(0,0,0,0) 100%)",
                  }}
                >
                  {item.char}
                </span>

                {/* Lit Face: Coral (#e46a68) to mid red (#a63232) to dark red (#4a1214) with top-edge highlight */}
                <span
                  className="relative z-10 inline-block bg-clip-text text-transparent select-none"
                  style={{
                    backgroundImage:
                      "linear-gradient(180deg, #e46a68 0%, #a63232 50%, #4a1214 100%)",
                    WebkitBackgroundClip: "text",
                    WebkitTextFillColor: "transparent",
                    filter: `drop-shadow(0px -1px 0.5px ${item.highlightColor})`,
                  }}
                >
                  {item.char}
                </span>
              </span>
            ))}
          </div>

          {/* Inter-word Space */}
          <span className="w-[0.26em] inline-block" />

          {/* Word: "Closer" */}
          <div className="flex items-baseline">
            {WORD_LETTERS_CLOSER.map((item, idx) => (
              <span key={`closer-${idx}`} className="relative inline-block overflow-visible">
                {/* Soft Ray Shadow */}
                <span
                  aria-hidden="true"
                  className="absolute inset-0 select-none pointer-events-none text-black font-serif font-bold"
                  style={{
                    color: "#000000",
                    opacity: "var(--shadow-opacity, 0.55)",
                    filter: "blur(var(--shadow-blur, 10px))",
                    transformOrigin: "50% -120px",
                    transform: `translate(${item.offsetX}, var(--shadow-length, 46px)) scale(1.08, 1.42) skewX(${item.skew})`,
                    WebkitMaskImage:
                      "linear-gradient(to bottom, rgba(0,0,0,1) 0%, rgba(0,0,0,0.65) 45%, rgba(0,0,0,0) 100%)",
                    maskImage:
                      "linear-gradient(to bottom, rgba(0,0,0,1) 0%, rgba(0,0,0,0.65) 45%, rgba(0,0,0,0) 100%)",
                  }}
                >
                  {item.char}
                </span>

                {/* Lit Face */}
                <span
                  className="relative z-10 inline-block bg-clip-text text-transparent select-none"
                  style={{
                    backgroundImage:
                      "linear-gradient(180deg, #e46a68 0%, #a63232 50%, #4a1214 100%)",
                    WebkitBackgroundClip: "text",
                    WebkitTextFillColor: "transparent",
                    filter: `drop-shadow(0px -1px 0.5px ${item.highlightColor})`,
                  }}
                >
                  {item.char}
                </span>
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* ── 5. Bottom Horizon Utility Bar ──────────────────────────────────────── */}
      <div className="max-w-6xl mx-auto px-6 py-8 flex flex-col sm:flex-row justify-between items-center text-[12px] text-white/35 relative z-10 border-t border-white/[0.04]">
        <div>© 2026 The Closer</div>
        <div className="flex items-center gap-6 mt-4 sm:mt-0">
          <Link href="/timeline" className="hover:text-white/80 transition-colors">
            Terms
          </Link>
          <Link href="/timeline" className="hover:text-white/80 transition-colors">
            Privacy
          </Link>
        </div>
      </div>
    </footer>
  );
}
