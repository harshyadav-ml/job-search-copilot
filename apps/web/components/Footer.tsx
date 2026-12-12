"use client";

import React, { useEffect, useRef } from "react";
import Link from "next/link";
import Image from "next/image";

interface FooterLinkItem {
  label: string;
  href: string;
  external?: boolean;
  accent?: boolean;
}

interface FooterColumn {
  title: string;
  ariaLabel: string;
  links: FooterLinkItem[];
}

const FOOTER_COLUMNS: FooterColumn[] = [
  {
    title: "Product",
    ariaLabel: "Product",
    links: [
      { label: "Role discovery", href: "/" },
      { label: "Discovered roles", href: "/shortlist" },
      { label: "Tailoring & Outreach", href: "/jobs" },
      { label: "Audit timeline", href: "/timeline" },
      { label: "Tailored resumes", href: "/jobs" },
    ],
  },
  {
    title: "Job sources",
    ariaLabel: "Job sources",
    links: [
      { label: "Wellfound", href: "https://wellfound.com", external: true },
      { label: "Remote OK", href: "https://remoteok.com", external: true },
      { label: "Naukri", href: "https://naukri.com", external: true },
      { label: "Discovered feed", href: "/shortlist" },
      { label: "Match scoring", href: "/shortlist" },
    ],
  },
  {
    title: "Architecture",
    ariaLabel: "Architecture",
    links: [
      { label: "Next.js Gateway", href: "/" },
      { label: "Discovery scrapers", href: "/shortlist" },
      { label: "Groq tailoring engine", href: "/jobs" },
      { label: "PDF comparison", href: "/jobs" },
      { label: "Outreach dispatch", href: "/jobs" },
      { label: "All workflows", href: "/jobs", accent: true },
    ],
  },
  {
    title: "Truth & Safety",
    ariaLabel: "Truth and safety",
    links: [
      { label: "Evidence ledger", href: "/jobs" },
      { label: "Zero-fabrication PDF", href: "/jobs" },
      { label: "Human review gate", href: "/jobs" },
      { label: "Dry-run mode", href: "/timeline" },
      { label: "Rate & daily caps", href: "/timeline" },
      { label: "View audit log", href: "/timeline", accent: true },
    ],
  },
  {
    title: "Project",
    ariaLabel: "Project",
    links: [
      { label: "Match scoring", href: "/shortlist" },
      { label: "Resume parser", href: "/shortlist" },
      { label: "Email guardrails", href: "/jobs" },
      { label: "System health", href: "/api/health", external: true },
      { label: "Search feed", href: "/" },
    ],
  },
];

const WORDMARK = "The Closer";
const WORDMARK_CHARS = WORDMARK.split("");

function makeRadialStops(rgb: string, alpha0: number): string {
  const steps = 18;
  const stops: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const pct = ((i / steps) * 100).toFixed(1);
    const t = i / steps;
    const a = (alpha0 * Math.pow(1 - t, 2.2)).toFixed(4);
    stops.push(`rgba(${rgb},${a}) ${pct}%`);
  }
  return stops.join(", ");
}

const MAIN_GLOW_BG = `radial-gradient(3.3em circle at var(--lx, 50%) calc(var(--ly, 0.28em) + 0.9em), ${makeRadialStops("218,32,36", 0.46)})`;
const BLOB_1_BG = `radial-gradient(closest-side, ${makeRadialStops("218,32,36", 0.1)})`;
const BLOB_2_BG = `radial-gradient(closest-side, ${makeRadialStops("218,32,36", 0.13)})`;
const BLOB_3_BG = `radial-gradient(closest-side, ${makeRadialStops("218,32,36", 0.09)})`;

const SHADOW_STEPS = 48;

function buildVolumetricShadow(
  charX: number,
  charY: number,
  lx: number,
  ly: number,
  emPx: number
): string {
  const dx = charX - lx;
  const dy = Math.max(24, charY - ly);
  const dist = Math.hypot(dx, dy) || 1;
  const ux = dx / dist;
  const uy = dy / dist;

  const stepLen = Math.max(1.1, (emPx / 200) * 2.5);
  const parts: string[] = [];

  for (let s = 1; s <= SHADOW_STEPS; s++) {
    const sx = (ux * stepLen * s).toFixed(1);
    const sy = (uy * stepLen * s).toFixed(1);
    const t = (s - 1) / (SHADOW_STEPS - 1);
    const alpha = Math.max(0.01, 0.92 * Math.pow(1 - t, 1.35)).toFixed(2);
    parts.push(`rgba(11,11,12,${alpha}) ${sx}px ${sy}px 0px`);
  }

  return parts.join(", ");
}

export function Footer() {
  const stageRef = useRef<HTMLDivElement>(null);
  const wordmarkRef = useRef<HTMLDivElement>(null);
  const charRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const cordPathRef = useRef<SVGPathElement>(null);
  const ghostCarrierRef = useRef<HTMLDivElement>(null);
  const blob1Ref = useRef<HTMLDivElement>(null);
  const blob2Ref = useRef<HTMLDivElement>(null);
  const blob3Ref = useRef<HTMLDivElement>(null);

  const draggingRef = useRef(false);
  const pointerTargetRef = useRef<{ x: number; y: number } | null>(null);
  const physRef = useRef({ x: 0, y: 0, vx: 0, vy: 0, initialized: false });

  useEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;

    const getMetrics = () => {
      const rect = stageEl.getBoundingClientRect();
      const computedFs = parseFloat(getComputedStyle(stageEl).fontSize || "180") || 180;
      const wmRect = wordmarkRef.current?.getBoundingClientRect();
      const anchorX = rect.width / 2;
      const ghostRestY = computedFs * 0.36;

      const centers = charRefs.current.map((el, i) => {
        if (!el) return anchorX + (i - (WORDMARK_CHARS.length - 1) / 2) * computedFs * 0.48;
        const r = el.getBoundingClientRect();
        return r.left - rect.left + r.width / 2;
      });
      const wordY = wmRect ? wmRect.top - rect.top + wmRect.height * 0.48 : computedFs * 0.95;

      return { rect, computedFs, wmRect, anchorX, ghostRestY, centers, wordY };
    };

    const initial = getMetrics();
    physRef.current.x = initial.anchorX;
    physRef.current.y = initial.ghostRestY;
    physRef.current.initialized = true;

    const updatePointer = (clientX: number, clientY: number) => {
      const rect = stageEl.getBoundingClientRect();
      pointerTargetRef.current = {
        x: Math.max(36, Math.min(rect.width - 36, clientX - rect.left)),
        y: Math.max(20, Math.min(rect.height - 30, clientY - rect.top)),
      };
    };

    const onMove = (e: PointerEvent) => {
      if (!draggingRef.current) return;
      updatePointer(e.clientX, e.clientY);
    };
    const onUp = () => {
      draggingRef.current = false;
      pointerTargetRef.current = null;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);

    let rafId = 0;
    let inView = true;
    const t0 = performance.now();
    let frameCount = 0;
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const tick = (now: number) => {
      const { rect, computedFs, wmRect, anchorX, ghostRestY, centers, wordY } = getMetrics();

      const t = (now - t0) / 1000;
      const swayX = prefersReduced ? 0 : Math.sin(t * 1.25) * Math.min(26, computedFs * 0.11);
      const swayY = prefersReduced ? 0 : Math.cos(t * 2.5) * (computedFs * 0.015);

      const targetX =
        draggingRef.current && pointerTargetRef.current ? pointerTargetRef.current.x : anchorX + swayX;
      const targetY =
        draggingRef.current && pointerTargetRef.current ? pointerTargetRef.current.y : ghostRestY + swayY;

      const stiffness = draggingRef.current ? 0.34 : 0.08;
      const damping = draggingRef.current ? 0.64 : 0.82;
      physRef.current.vx = (physRef.current.vx + (targetX - physRef.current.x) * stiffness) * damping;
      physRef.current.vy = (physRef.current.vy + (targetY - physRef.current.y) * stiffness) * damping;
      physRef.current.x += physRef.current.vx;
      physRef.current.y += physRef.current.vy;

      const lx = physRef.current.x;
      const ly = physRef.current.y;
      const wx = wmRect ? wmRect.left - rect.left : rect.width * 0.1;
      const wy = wmRect ? wmRect.top - rect.top : computedFs * 0.66;

      // Update CSS vars directly on DOM node (zero React re-renders)
      stageEl.style.setProperty("--lx", `${lx.toFixed(1)}px`);
      stageEl.style.setProperty("--ly", `${ly.toFixed(1)}px`);
      stageEl.style.setProperty("--wx", `${wx.toFixed(1)}px`);
      stageEl.style.setProperty("--wy", `${wy.toFixed(1)}px`);

      const ghostAttachY = ly - computedFs * 0.14;
      const cordStartY = -computedFs * 0.23;
      const cordMidX = (anchorX + lx) / 2;
      const cordMidY = (cordStartY + ghostAttachY) / 2;
      const angleRad =
        Math.atan2(lx - anchorX, Math.max(40, ly + computedFs * 0.23)) * -0.45;

      if (cordPathRef.current) {
        cordPathRef.current.setAttribute(
          "d",
          `M ${anchorX.toFixed(1)} ${cordStartY.toFixed(1)} Q ${cordMidX.toFixed(1)} ${cordMidY.toFixed(1)} ${lx.toFixed(1)} ${ghostAttachY.toFixed(1)}`
        );
        cordPathRef.current.setAttribute(
          "stroke-width",
          Math.max(1, (computedFs / 290) * 1.39).toFixed(2)
        );
        cordPathRef.current.style.opacity = "1";
      }

      if (ghostCarrierRef.current) {
        ghostCarrierRef.current.style.left = "0px";
        ghostCarrierRef.current.style.transform = `translate(${lx.toFixed(1)}px, ${ghostAttachY.toFixed(1)}px) rotate(${angleRad.toFixed(4)}rad)`;
      }

      if (!prefersReduced) {
        if (blob1Ref.current) {
          blob1Ref.current.style.transform = `translateX(${(Math.sin(t * 0.45) * 6).toFixed(2)}%)`;
        }
        if (blob2Ref.current) {
          blob2Ref.current.style.transform = `translateX(${(Math.sin(t * 0.35 + 2.1) * 8).toFixed(2)}%)`;
        }
        if (blob3Ref.current) {
          blob3Ref.current.style.transform = `translateX(${(Math.cos(t * 0.4 + 0.8) * 9).toFixed(2)}%)`;
        }
      }

      // Update per-letter cast shadows every 2nd frame or during drag
      if (frameCount % 2 === 0 || draggingRef.current || prefersReduced) {
        for (let idx = 0; idx < WORDMARK_CHARS.length; idx++) {
          const spanEl = charRefs.current[idx];
          if (!spanEl || WORDMARK_CHARS[idx] === " ") continue;
          spanEl.style.textShadow = buildVolumetricShadow(centers[idx], wordY, lx, ly, computedFs);
        }
      }
      frameCount++;

      if (!prefersReduced && (inView || draggingRef.current)) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    };

    const observer =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            (entries) => {
              inView = entries.some((e) => e.isIntersecting);
              if (inView && !prefersReduced && !rafId) {
                rafId = requestAnimationFrame(tick);
              }
            },
            { threshold: 0.01 }
          )
        : null;
    observer?.observe(stageEl);

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      observer?.disconnect();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, []);

  return (
    <footer className="relative isolate overflow-hidden bg-[#0b0b0c] text-[#f5f5f7]">
      {/* ── 1. Top Logo, Statement & 5-Column Directory Grid ────────────────── */}
      <div className="mx-auto max-w-6xl px-5 pt-16 pb-16 md:px-6 md:pt-28 md:pb-24">
        <Link href="/" aria-label="The Closer home" className="inline-block">
          <Image
            src="/images/logo-icon.png"
            alt="The Closer"
            width={34}
            height={34}
          />
        </Link>

        <p className="mt-5 max-w-[620px] font-serif text-[28px] leading-[1.12] tracking-[-0.035em] text-balance md:text-[38px]">
          Skip the pile.{" "}
          <span className="text-white/40">The Closer writes to startup founders for you.</span>
        </p>

        <div className="mt-14 grid grid-cols-2 gap-x-8 gap-y-11 sm:grid-cols-3 md:mt-20 lg:grid-cols-5">
          {FOOTER_COLUMNS.map((col) => (
            <nav key={col.title} aria-label={col.ariaLabel}>
              <h3 className="text-[13px] text-white/40 font-normal">{col.title}</h3>
              <ul className="mt-4 flex flex-col gap-2.5">
                {col.links.map((item) => {
                  const linkClasses = item.accent
                    ? "group inline-flex items-center gap-1.5 text-[14px] text-[#ffd7ad] transition-colors duration-150 hover:text-white"
                    : "group relative inline-block text-[14px] text-white/75 transition-colors duration-150 hover:text-white";

                  const inner = item.accent ? (
                    <>
                      <span>{item.label}</span>
                      <span
                        aria-hidden="true"
                        className="transition-transform duration-200 ease-out group-hover:translate-x-0.5"
                      >
                        →
                      </span>
                    </>
                  ) : (
                    <>
                      {item.label}
                      <span
                        aria-hidden="true"
                        className="absolute -bottom-0.5 left-0 h-px w-full origin-left scale-x-0 bg-white/50 transition-transform duration-200 ease-out group-hover:scale-x-100"
                      />
                    </>
                  );

                  return (
                    <li key={item.label}>
                      {item.external ? (
                        <a
                          href={item.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={linkClasses}
                        >
                          {inner}
                        </a>
                      ) : (
                        <Link href={item.href} className={linkClasses}>
                          {inner}
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ul>
            </nav>
          ))}
        </div>
      </div>

      {/* ── 2. Illuminated Stage + Volumetric Ray Shadows ───── */}
      <div
        ref={stageRef}
        aria-hidden="true"
        className="relative pt-[0.66em] pb-[0.34em] select-none"
        style={
          {
            fontSize: "clamp(40px, 13.2vw, 188px)",
            "--lx": "50%",
            "--ly": "0.28em",
            "--wx": "0px",
            "--wy": "0px",
          } as React.CSSProperties
        }
      >
        {/* Multi-layered crimson stage light with cubic falloff & grain overlay (always opacity 1) */}
        <div
          className="pointer-events-none absolute inset-x-0 -top-[0.9em] -bottom-[0.5em] -z-10 overflow-hidden"
          style={{
            maskImage: "linear-gradient(transparent 0px, black 38%, black 80%, transparent 100%)",
            WebkitMaskImage:
              "linear-gradient(transparent 0px, black 38%, black 80%, transparent 100%)",
          }}
        >
          <div className="absolute inset-0" style={{ background: MAIN_GLOW_BG }} />
          <div
            ref={blob1Ref}
            className="absolute rounded-full blur-[0.22em]"
            style={{
              left: "-10%",
              top: "40%",
              width: "60%",
              height: "66%",
              background: BLOB_1_BG,
            }}
          />
          <div
            ref={blob2Ref}
            className="absolute rounded-full blur-[0.22em]"
            style={{
              left: "22%",
              top: "30%",
              width: "58%",
              height: "74%",
              background: BLOB_2_BG,
            }}
          />
          <div
            ref={blob3Ref}
            className="absolute rounded-full blur-[0.22em]"
            style={{
              left: "56%",
              top: "44%",
              width: "56%",
              height: "60%",
              background: BLOB_3_BG,
            }}
          />
          <div
            className="absolute inset-0 opacity-[0.07] mix-blend-overlay"
            style={{
              backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='220' height='220'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 0.55 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E")`,
            }}
          />
        </div>

        {/* Dynamic Suspension Cord */}
        <svg className="pointer-events-none absolute inset-0 z-20 size-full overflow-visible">
          <path
            ref={cordPathRef}
            fill="none"
            stroke="rgba(255,255,255,0.38)"
            strokeLinecap="round"
            d="M 0 0"
            style={{ opacity: 0 }}
            strokeWidth="1.2"
          />
        </svg>

        {/* Draggable / Swinging Ghost Lamp (centered default on SSR, shifted right-on-crown) */}
        <div
          ref={ghostCarrierRef}
          className="absolute top-0 z-20 size-0"
          style={{
            left: "50%",
            transform: "translate(0px, 0.22em)",
          }}
        >
          <div
            role="presentation"
            onPointerDown={(e) => {
              e.preventDefault();
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {}
              draggingRef.current = true;
              const stageEl = stageRef.current;
              if (stageEl) {
                const rect = stageEl.getBoundingClientRect();
                pointerTargetRef.current = {
                  x: Math.max(36, Math.min(rect.width - 36, e.clientX - rect.left)),
                  y: Math.max(20, Math.min(rect.height - 30, e.clientY - rect.top)),
                };
              }
            }}
            className="absolute cursor-grab touch-none active:cursor-grabbing"
            style={{
              top: "-0.032em",
              left: "-0.192em",
              width: "0.34em",
              height: "0.34em",
            }}
          >
            <Image
              src="/images/logo-icon.png"
              alt=""
              width={200}
              height={200}
              draggable={false}
              className="size-full drop-shadow-[0_0_0.09em_rgba(218,32,36,0.7)]"
            />
          </div>
        </div>

        {/* Display Wordmark: always visible at full opacity; shadow + lit face aligned identically */}
        <div className="relative flex justify-center px-6">
          <div
            ref={wordmarkRef}
            className="relative font-serif font-bold leading-[0.96] tracking-[-0.04em] whitespace-nowrap"
          >
            <span className="text-transparent inline-block px-[0.12em] py-[0.06em]">
              {WORDMARK_CHARS.map((ch, idx) => (
                <span
                  key={idx}
                  ref={(el) => {
                    charRefs.current[idx] = el;
                  }}
                  style={{
                    textShadow:
                      ch === " "
                        ? "none"
                        : "rgba(11,11,12,0.85) 0px 8px 0px, rgba(11,11,12,0.55) 0px 22px 0px, rgba(11,11,12,0.25) 0px 42px 0px",
                  }}
                >
                  {ch}
                </span>
              ))}
            </span>

            <span
              className="absolute inset-0 bg-clip-text text-transparent inline-block px-[0.12em] py-[0.06em]"
              style={{
                backgroundImage:
                  "radial-gradient(3.4em 2.4em at calc(var(--lx, 50%) - var(--wx, 0px)) calc(var(--ly, 0.28em) - var(--wy, 0px)), #ffe9e3 0%, #ffbcb1 10%, rgba(244,96,84,0.82) 26%, rgba(214,70,64,0.5) 44%, rgba(255,230,226,0.2) 68%, rgba(255,255,255,0.22) 100%)",
                WebkitBackgroundClip: "text",
                WebkitTextFillColor: "transparent",
              }}
            >
              {WORDMARK}
            </span>
          </div>
        </div>
      </div>

      {/* ── 3. Bottom Horizon Utility Bar ──────────────────────────────────── */}
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-8 gap-y-2 px-5 py-6 text-[13px] text-white/40 md:px-6">
        <span>© 2026 The Closer</span>
        <span className="flex items-center gap-6">
          <Link href="/terms" className="transition-colors duration-150 hover:text-white">
            Terms
          </Link>
          <Link href="/privacy" className="transition-colors duration-150 hover:text-white">
            Privacy
          </Link>
        </span>
      </div>
    </footer>
  );
}
