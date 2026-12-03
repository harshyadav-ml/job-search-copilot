"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Briefcase, ArrowUpRight, Clock, AlertCircle, CheckCircle2, Shield, Search, Loader2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { usePipeline } from "@/context/PipelineContext";
import { getSafeJobUrl } from "@/lib/url-helper";

interface PipelineJobItem {
  job_id: string;
  state: string;
  profile_id?: string;
  run_id?: string;
  draft_id?: string;
  match_score?: number;
  last_error?: string;
  updated_at?: string;
  title?: string;
  company?: string;
  location?: string;
  source?: string;
  url?: string;
  apply_url?: string;
}

export default function JobsIndexPage() {
  const { isSearching, progressText, searchStatus } = usePipeline();
  const [jobs, setJobs] = useState<PipelineJobItem[]>([]);
  const [loading, setLoading] = useState(true);
  const liveRefreshRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadInbox = async () => {
    try {
      const res = await fetch("/api/pipeline/inbox");
      if (res.ok) {
        const data = await res.json();
        if (data.inbox && Array.isArray(data.inbox) && data.inbox.length > 0) {
          setJobs(data.inbox);
          setLoading(false);
          return;
        }
      }

      // If inbox is empty, check all pipeline jobs
      const jobsRes = await fetch("/api/pipeline/jobs");
      if (jobsRes.ok) {
        const data = await jobsRes.json();
        if (data.jobs && Array.isArray(data.jobs) && data.jobs.length > 0) {
          setJobs(data.jobs);
          setLoading(false);
          return;
        }
      }
    } catch {
      // Safe catch
    }

    setJobs([]);
    setLoading(false);
  };

  // Initial load
  useEffect(() => {
    loadInbox();
  }, []);

  // Auto-refresh every 3s while a search is running so newly discovered jobs appear
  useEffect(() => {
    if (isSearching) {
      liveRefreshRef.current = setInterval(() => {
        loadInbox();
      }, 3000);
    } else {
      if (liveRefreshRef.current) {
        clearInterval(liveRefreshRef.current);
        liveRefreshRef.current = null;
      }
      // Final refresh once search completes
      loadInbox();
    }
    return () => {
      if (liveRefreshRef.current) {
        clearInterval(liveRefreshRef.current);
        liveRefreshRef.current = null;
      }
    };
  }, [isSearching]);

  const getStateBadge = (state: string) => {
    switch (state) {
      case "tailored":
        return <Badge variant="warning" className="gap-1 font-mono text-xs"><Clock className="h-3 w-3" /> Review Pending</Badge>;
      case "composed":
        return <Badge variant="default" className="gap-1 font-mono text-xs"><AlertCircle className="h-3 w-3" /> Approval Pending</Badge>;
      case "tailoring":
        return <Badge variant="secondary" className="gap-1 font-mono text-xs animate-pulse"><Clock className="h-3 w-3" /> Tailoring...</Badge>;
      case "shortlisted":
        return <Badge variant="outline" className="gap-1 font-mono text-xs text-primary border-primary/30">Shortlisted</Badge>;
      case "drafted":
      case "sent":
        return <Badge variant="success" className="gap-1 font-mono text-xs"><CheckCircle2 className="h-3 w-3" /> {state.toUpperCase()}</Badge>;
      case "compose_blocked":
      case "tailor_failed":
        return <Badge variant="destructive" className="gap-1 font-mono text-xs"><AlertCircle className="h-3 w-3" /> {state.toUpperCase()}</Badge>;
      default:
        return <Badge variant="outline" className="font-mono text-xs">{state.toUpperCase()}</Badge>;
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6 py-4 px-4 sm:px-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground flex items-center gap-2">
            <Briefcase className="h-6 w-6 text-primary" />
            Pipeline Jobs & Review Inbox
          </h1>
          <p className="text-muted-foreground text-sm">
            Review tailored bullets, approve deliverable drafts, and manage pipeline progression.
          </p>
        </div>
        <Link href="/shortlist">
          <Button variant="outline" size="sm" className="gap-2 text-xs">
            View Shortlist <ArrowUpRight className="h-3.5 w-3.5" />
          </Button>
        </Link>
      </div>

      {/* Live search banner */}
      {isSearching && (
        <div className="p-3.5 rounded-lg bg-blue-50 border border-blue-200 text-xs font-mono text-blue-700 flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin shrink-0" />
          <span>{progressText || searchStatus || "Scraping sources... Jobs will appear as each source completes."}</span>
        </div>
      )}

      {loading ? (
        <div className="text-center py-16 text-muted-foreground text-sm">
          Loading pipeline jobs...
        </div>
      ) : jobs.length === 0 ? (
        <Card className="border-dashed border-border/80 p-12 text-center">
          <div className="max-w-md mx-auto space-y-4">
            <div className="w-12 h-12 rounded-full bg-primary/10 text-primary flex items-center justify-center mx-auto">
              <Search className="h-6 w-6" />
            </div>
            <h3 className="font-semibold text-lg text-foreground">
              {isSearching ? "Scraping in progress..." : "No active pipeline jobs yet"}
            </h3>
            <p className="text-sm text-muted-foreground">
              {isSearching
                ? "Jobs will populate here as each source finishes scraping."
                : "Search for startup jobs on the home page or select opportunities from your shortlist to initiate tailoring."}
            </p>
            {!isSearching && (
              <div className="pt-2">
                <Link href="/">
                  <Button className="gap-2 font-medium">
                    Search Startup Roles <ArrowUpRight className="h-4 w-4" />
                  </Button>
                </Link>
              </div>
            )}
          </div>
        </Card>
      ) : (
        <div className="grid gap-4">
          {jobs.map((job) => (
            <Card key={job.job_id} className="border-border/60 bg-card/60 backdrop-blur hover:border-border transition-colors">
              <CardContent className="p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="font-semibold text-base text-foreground">{job.title || "Software Engineer"}</span>
                    <span className="text-xs text-muted-foreground font-mono">at {job.company || "Startup"}</span>
                    {job.location && (
                      <Badge variant="outline" className="text-[11px] font-normal py-0">
                        {job.location}
                      </Badge>
                    )}
                    {getStateBadge(job.state)}
                  </div>
                  <div className="text-xs font-mono text-muted-foreground flex flex-wrap gap-x-3 gap-y-1">
                    <span>ID: <strong className="text-foreground">{job.job_id}</strong></span>
                    <span>Source: <span className="capitalize">{job.source || "direct"}</span></span>
                    {job.match_score !== undefined && job.match_score !== null && (
                      <span>Match: <strong className="text-foreground">{job.match_score}%</strong></span>
                    )}
                    {job.run_id && <span>Run: {job.run_id}</span>}
                    {job.draft_id && <span>Draft: {job.draft_id}</span>}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <Link
                    href={`/job/${job.job_id}`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary/10 border border-primary/30 text-xs font-semibold text-primary hover:bg-primary/20 transition-colors"
                  >
                    Open Workspace <ArrowUpRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
