import type { Metadata } from "next";
import "./globals.css";
import { AppProvider } from "@/lib/context";
import Link from "next/link";

/* ── Fonts ──────────────────────────────────────────────────────
   Inter is loaded at runtime by the browser via CSS font-family
   fallback chain. We do NOT use next/font/google here because
   the Docker build environment has no outbound internet access,
   and next/font/google fetches font files from Google's CDN at
   build time — which fails with ECONNREFUSED inside the container.

   The CSS variable --font-inter is set in globals.css using a
   system font stack. Inter is listed first; if it is already
   installed in the user's OS it renders pixel-perfect. All
   Tailwind classes (font-sans, font-display) continue to work.
────────────────────────────────────────────────────────────── */

export const metadata: Metadata = {
  title: "Resume Shapeshifter — AI-Powered Resume Tailoring",
  description:
    "Upload your resume and a job description. Get an AI-tailored resume with a side-by-side diff, match score, gap analysis, and downloadable PDFs — all grounded in truth.",
  keywords: [
    "resume tailoring",
    "AI resume",
    "job application",
    "resume optimizer",
    "ATS resume",
    "resume builder",
  ],
  openGraph: {
    title: "Resume Shapeshifter",
    description: "AI-powered resume tailoring with full explainability.",
    type: "website",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="antialiased font-sans">
        <AppProvider>
          {/* ── Global Nav ─────────────────────────────────────────── */}
          <nav className="sticky top-0 z-50 border-b border-white/[0.06] bg-[#0c0c0e]/90 backdrop-blur-xl">
            {/* Top hairline accent */}
            <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/10 to-transparent" />

            <div className="max-w-7xl mx-auto px-6 h-14 flex items-center justify-between">
              {/* Wordmark */}
              <Link
                href="/"
                className="flex items-center hover:opacity-80 transition-opacity"
                aria-label="Resume Shapeshifter Home"
              >
                <span className="font-display font-bold text-sm tracking-tight text-white">
                  Resume Shapeshifter
                </span>
              </Link>

              {/* Nav links */}
              <div className="flex items-center gap-1">
                <Link
                  href="/history"
                  id="nav-history"
                  className="text-[13px] text-zinc-500 hover:text-zinc-200 transition-colors font-medium px-3 py-1.5 rounded-lg hover:bg-white/5"
                >
                  History
                </Link>
                <Link
                  href="/input"
                  id="nav-get-started"
                  className="text-[13px] font-semibold text-zinc-950 bg-zinc-100 hover:bg-white transition-all px-4 py-1.5 rounded-full"
                >
                  Get Started
                </Link>
              </div>
            </div>
          </nav>

          {children}
        </AppProvider>
      </body>
    </html>
  );
}
