"use client";

import React from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { Search, Compass, Briefcase, Clock } from "lucide-react";
import { usePipeline } from "@/context/PipelineContext";

export function Navbar() {
  const pathname = usePathname();
  const {
    isSearching,
    searchPhase,
    lastSearchFoundCount,
    activeSearchJobIds,
    isDryRun,
    toggleDryRun,
    outreachLimits,
    refreshOutreachStatus,
  } = usePipeline();
  const liveCount = lastSearchFoundCount > 0 ? lastSearchFoundCount : activeSearchJobIds.length;
  const liveServerBlocked = !isDryRun && outreachLimits.outreachOnline && !outreachLimits.allowLiveDispatch;

  if (pathname === "/unlock") {
    return null;
  }

  const navItems = [
    { href: "/", label: "Search", icon: Search },
    { href: "/shortlist", label: "Discovered", icon: Compass },
    { href: "/jobs", label: "Tailoring & Outreach", icon: Briefcase },
    { href: "/timeline", label: "Timeline", icon: Clock },
  ];

  return (
    <header className="sticky top-0 z-50 w-full border-b border-gray-200/80 bg-white/90 backdrop-blur-md">
      <div className="mx-auto grid h-16 max-w-screen-xl grid-cols-[auto_1fr_auto] items-center gap-4 px-4 sm:px-6">
        {/* Left: Brand */}
        <Link href="/" className="flex items-center gap-2.5 hover:opacity-85 transition-opacity shrink-0">
          <Image
            src="/images/logo-icon.png"
            alt="The Closer"
            width={36}
            height={36}
            className="shrink-0 rounded-full"
          />
          <span className="font-serif font-bold text-xl tracking-tight text-gray-900 whitespace-nowrap">
            The Closer
          </span>
        </Link>

        {/* Center: Clean Underline Navigation Tabs */}
        <div className="hidden md:flex justify-center min-w-0">
          <nav
            aria-label="Primary"
            className="inline-flex items-center gap-6"
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = pathname === item.href || (item.href !== "/" && pathname?.startsWith(item.href));
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`relative inline-flex h-16 items-center gap-1.5 px-1 text-[13px] font-sans transition-colors whitespace-nowrap ${
                    isActive
                      ? "text-gray-900 font-semibold"
                      : "text-gray-500 hover:text-gray-900 font-medium"
                  }`}
                >
                  <Icon className={`h-3.5 w-3.5 shrink-0 ${isActive ? "text-gray-900" : "text-gray-400"}`} />
                  <span>{item.label}</span>
                  {item.href === "/shortlist" && isSearching && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 leading-none">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#25D366] animate-pulse shrink-0" />
                      {liveCount > 0 ? liveCount : null}
                    </span>
                  )}
                  {item.href === "/shortlist" && !isSearching && searchPhase === "completed" && liveCount > 0 && (
                    <span className="inline-flex items-center rounded-full bg-[#25D366]/15 border border-emerald-200 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 leading-none">
                      {liveCount}
                    </span>
                  )}
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-gray-900"
                    />
                  )}
                </Link>
              );
            })}
          </nav>
        </div>

        {/* Right: Dry Run Switch and Send Caps */}
        <div className="flex items-center justify-end gap-2.5 shrink-0">

          {/* Sliding Switch for Dry Run vs Live */}
          <button
            type="button"
            role="switch"
            aria-checked={!isDryRun}
            onClick={toggleDryRun}
            title={
              isDryRun
                ? "Dry Run active: emails are simulated safely. Click to switch to Live Send."
                : liveServerBlocked
                ? "Server ALLOW_LIVE_DISPATCH is false — dispatches will simulate safely."
                : !outreachLimits.outreachOnline
                ? "Live Send selected — waiting for Outreach service to finish starting."
                : "Live Send active: approved emails will be sent via Gmail. Click to switch to Dry Run."
            }
            className="inline-flex h-8 items-center gap-2 rounded-full border border-gray-200/90 bg-white pl-2.5 pr-1.5 text-xs font-sans text-gray-800 hover:border-gray-300 transition-colors cursor-pointer shadow-2xs"
          >
            {liveServerBlocked && (
              <span className="h-1.5 w-1.5 rounded-full bg-amber-500 shrink-0" title="Server ALLOW_LIVE_DISPATCH=false" />
            )}
            <span className="font-medium whitespace-nowrap">
              {isDryRun ? "Dry Run" : "Live Send"}
            </span>
            <span
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                isDryRun ? "bg-amber-500/85" : liveServerBlocked ? "bg-amber-500" : "bg-emerald-500"
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform ${
                  isDryRun ? "translate-x-0.5" : "translate-x-[18px]"
                }`}
              />
            </span>
          </button>

          {outreachLimits.outreachOnline ? (
            <div
              title={`Outreach send limits — Daily: max ${outreachLimits.maxDailySends} real emails per 24h. Session: max ${outreachLimits.maxSessionSends} real emails per session.`}
              className="hidden sm:flex h-8 items-center gap-2 text-xs font-sans text-gray-600 bg-gray-50/90 border border-gray-200/80 px-3 rounded-full"
            >
              <span>
                Daily <strong className="font-semibold text-gray-900">{outreachLimits.dailyRemaining}</strong>
              </span>
              <span className="text-gray-300">/</span>
              <span>
                Session <strong className="font-semibold text-gray-900">{outreachLimits.sessionRemaining}</strong>
              </span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void refreshOutreachStatus()}
              title="Outreach microservice is currently offline — click to retry connection."
              className="hidden sm:flex h-8 items-center gap-1.5 text-xs font-sans text-gray-500 bg-gray-50/90 border border-gray-200/80 px-3 rounded-full hover:border-gray-300 hover:text-gray-700 transition-colors cursor-pointer"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-gray-400 shrink-0" />
              <span>Outreach offline</span>
            </button>
          )}
        </div>
      </div>

      {/* Compact Mobile Nav Bar */}
      <nav aria-label="Mobile navigation" className="flex md:hidden items-center gap-1 overflow-x-auto border-t border-gray-100 px-3 py-2">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = pathname === item.href || (item.href !== "/" && pathname?.startsWith(item.href));
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-sans whitespace-nowrap ${
                isActive ? "bg-gray-900 text-white font-medium" : "text-gray-600 bg-gray-100/70"
              }`}
            >
              <Icon className="h-3 w-3 shrink-0" />
              <span>{item.label}</span>
              {item.href === "/shortlist" && isSearching && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold leading-none">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#25D366] animate-pulse shrink-0" />
                  {liveCount > 0 ? liveCount : null}
                </span>
              )}
              {item.href === "/shortlist" && !isSearching && searchPhase === "completed" && liveCount > 0 && (
                <span className="inline-flex items-center rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold leading-none">
                  {liveCount}
                </span>
              )}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
