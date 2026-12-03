"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { Sparkles, Shield, Search, ListFilter, Briefcase, History, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { usePipeline } from "@/context/PipelineContext";

export function Navbar() {
  const pathname = usePathname();
  const { isSearching, progressText, searchStatus } = usePipeline();
  const [caps, setCaps] = useState({ daily: 10, session: 5, dryRun: true });

  const navItems = [
    { href: "/", label: "Search", icon: Search },
    { href: "/shortlist", label: "Shortlist", icon: ListFilter },
    { href: "/jobs", label: "Jobs", icon: Briefcase },
    { href: "/timeline", label: "Timeline", icon: History },
  ];

  return (
    <header className="sticky top-0 z-50 w-full border-b border-gray-200 bg-white/95 backdrop-blur supports-[backdrop-filter]:bg-white/80">
      <div className="flex h-16 max-w-screen-xl items-center justify-between px-4 sm:px-6 mx-auto">
        <div className="flex items-center gap-8 min-w-0">
          <Link href="/" className="flex items-center gap-2.5 hover:opacity-85 transition-opacity shrink-0">
            <Image
              src="/images/logo-icon.png"
              alt="The Closer"
              width={34}
              height={34}
              className="shrink-0 rounded-full"
            />
            <span className="font-serif font-bold text-lg tracking-tight text-gray-900 whitespace-nowrap">
              The Closer
            </span>
          </Link>

          <nav className="hidden md:flex items-center gap-1 text-sm font-medium">
            {navItems.map((item) => {
              const isActive = pathname === item.href || (item.href !== "/" && pathname?.startsWith(item.href));
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`px-3.5 py-1.5 rounded-full transition-colors text-xs font-medium font-sans ${
                    isActive
                      ? "bg-gray-100 text-gray-900 font-semibold"
                      : "text-gray-600 hover:text-gray-900 hover:bg-gray-50"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-3">
          {/* Live search status indicator — shows across all tabs while scraping */}
          {isSearching && (
            <div className="hidden sm:flex items-center gap-1.5 px-3 py-1 rounded-full border border-blue-200 bg-blue-50 text-xs font-sans text-blue-700">
              <Loader2 className="h-3 w-3 animate-spin shrink-0 text-blue-600" />
              <span>Searching...</span>
            </div>
          )}

          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full border border-gray-200 bg-white text-[11px] font-mono tracking-wider text-gray-700 font-semibold shadow-xs">
            <span>🛡️</span>
            DRY RUN
          </span>

          <div className="hidden sm:flex items-center gap-2 text-xs font-mono text-gray-600 bg-white border border-gray-200 px-3 py-1 rounded-full shadow-xs">
            <span>Daily: <strong className="text-gray-900">{caps.daily}</strong> left</span>
            <span className="text-gray-300">•</span>
            <span>Session: <strong className="text-gray-900">{caps.session}</strong> left</span>
          </div>
        </div>
      </div>
    </header>
  );
}
