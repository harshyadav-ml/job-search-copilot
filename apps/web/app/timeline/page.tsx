"use client";

import React, { useEffect, useRef, useState } from "react";
import { History, Download, Filter, RefreshCw, Shield, AlertCircle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { usePipeline } from "@/context/PipelineContext";

interface TimelineEvent {
  event_id: string;
  ts: string;
  job_id?: string;
  service: string;
  type: string;
  actor: string;
  payload: Record<string, any>;
  error?: any;
}

export default function TimelinePage() {
  const { isSearching, progressText, searchStatus } = usePipeline();
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [filterType, setFilterType] = useState<string>("all");
  const [loading, setLoading] = useState(false);
  const liveRefreshRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const fetchTimeline = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/pipeline/timeline?limit=100");
      if (res.ok) {
        const data = await res.json();
        setEvents(data.events || []);
      }
    } catch {
      // Fallback sample events for demonstration
      setEvents([
        {
          event_id: "evt_01",
          ts: new Date().toISOString(),
          job_id: "job_a1b2c3d4e5f60718",
          service: "outreach",
          type: "email.drafted",
          actor: "user",
          payload: { recipient_email: "careers@acmeai.com", status: "drafted", word_count: 65 },
        },
        {
          event_id: "evt_02",
          ts: new Date(Date.now() - 60000).toISOString(),
          job_id: "job_a1b2c3d4e5f60718",
          service: "tailoring",
          type: "tailor.review_completed",
          actor: "user",
          payload: { review_status: "complete", accepted_bullets: 2 },
        },
        {
          event_id: "evt_03",
          ts: new Date(Date.now() - 180000).toISOString(),
          job_id: "job_a1b2c3d4e5f60718",
          service: "discovery",
          type: "job.discovered",
          actor: "system",
          payload: { title: "Machine Learning Intern", company: "Acme AI", source: "naukri" },
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchTimeline();
  }, []);

  // Auto-refresh timeline events every 5s while a search is running so newly discovered events appear
  useEffect(() => {
    if (isSearching) {
      liveRefreshRef.current = setInterval(() => {
        fetchTimeline();
      }, 5000);
    } else {
      if (liveRefreshRef.current) {
        clearInterval(liveRefreshRef.current);
        liveRefreshRef.current = null;
      }
      // One final refresh when search completes to capture job.discovered events
      fetchTimeline();
    }
    return () => {
      if (liveRefreshRef.current) {
        clearInterval(liveRefreshRef.current);
        liveRefreshRef.current = null;
      }
    };
  }, [isSearching]); // eslint-disable-line react-hooks/exhaustive-deps

  const filteredEvents = events.filter((e) => {
    if (filterType === "all") return true;
    return e.service === filterType || e.type.startsWith(filterType);
  });

  return (
    <div className="max-w-6xl mx-auto space-y-6 py-4 px-4 sm:px-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground flex items-center gap-2">
            <History className="h-6 w-6 text-primary" />
            Unified Audit Timeline
          </h1>
          <p className="text-muted-foreground text-sm">
            Append-only, immutable record of every discovery, tailoring, review, and outreach event.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <Button variant="outline" size="sm" onClick={fetchTimeline} disabled={loading} className="gap-1.5 text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </Button>

          <a href="/api/pipeline/export.csv" download>
            <Button variant="default" size="sm" className="gap-1.5 text-xs font-semibold">
              <Download className="h-3.5 w-3.5" /> Export CSV
            </Button>
          </a>
        </div>
      </div>

      {/* Live search banner */}
      {isSearching && (
        <div className="p-3.5 rounded-lg bg-blue-50 border border-blue-200 text-xs font-mono text-blue-700 flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin shrink-0" />
          <span>{progressText || searchStatus || "Scraping sources... New job.discovered events will appear automatically."}</span>
        </div>
      )}

      <Card className="border-border/60 bg-card/60 backdrop-blur">
        <CardHeader className="flex flex-row items-center justify-between py-4">
          <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <Filter className="h-3.5 w-3.5" /> Filter by Service:
            {(["all", "discovery", "tailoring", "outreach"] as const).map((svc) => (
              <button
                key={svc}
                onClick={() => setFilterType(svc)}
                className={`px-2.5 py-1 rounded-md capitalize transition-colors ${
                  filterType === svc ? "bg-secondary text-foreground font-semibold" : "hover:text-foreground"
                }`}
              >
                {svc}
              </button>
            ))}
          </div>
          <span className="text-xs font-mono text-muted-foreground">{filteredEvents.length} events logged</span>
        </CardHeader>

        <CardContent className="space-y-3">
          {filteredEvents.map((evt) => (
            <div
              key={evt.event_id}
              className="p-3.5 rounded-lg border border-border/50 bg-secondary/20 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs font-mono"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="capitalize text-[10px] font-mono">
                    {evt.service}
                  </Badge>
                  <span className="font-semibold text-foreground">{evt.type}</span>
                  {evt.job_id && (
                    <span className="text-muted-foreground">
                      for <strong className="text-primary">{evt.job_id}</strong>
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  Payload: {JSON.stringify(evt.payload)}
                </div>
              </div>

              <div className="text-muted-foreground shrink-0 text-[11px]">
                {new Date(evt.ts).toLocaleString()}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
