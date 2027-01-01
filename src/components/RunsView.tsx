import { useState, useEffect, useCallback } from "react";
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import type { AutomationRunRecord, PlatformType } from "../shared/types";
import { api, formatDuration, formatTimestamp } from "../utils/api";

interface RunsViewProps {
  onNotify: (msg: string, isError?: boolean) => void;
  refreshToken: number;
}

const PLATFORM_FILTERS: Array<{ key: "ALL" | PlatformType; label: string }> = [
  { key: "ALL", label: "All Runs" },
  { key: "FACEBOOK", label: "Facebook" },
  { key: "INSTAGRAM", label: "Instagram" },
];

export function RunsView({ onNotify, refreshToken }: RunsViewProps) {
  const [runs, setRuns] = useState<AutomationRunRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [platformFilter, setPlatformFilter] = useState<"ALL" | PlatformType>("ALL");

  const loadRuns = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getRuns();
      setRuns(res.runs);
      if (res.runs.length > 0 && !expandedId) {
        setExpandedId(res.runs[0].id);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Failed to load run history.", true);
    } finally {
      setLoading(false);
    }
  }, [onNotify, expandedId]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns, refreshToken]);

  const filteredRuns = runs.filter(
    (r) => platformFilter === "ALL" || (r.platform || "FACEBOOK") === platformFilter,
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-xs text-slate-500">
            Last{" "}
            <span className="font-mono font-medium text-slate-900 tabular-nums">
              {filteredRuns.length}
            </span>{" "}
            executed cycles with phase-by-phase logs
          </p>
          <div className="flex items-center gap-1 rounded-md border border-slate-200 bg-slate-100 p-1">
            {PLATFORM_FILTERS.map((pf) => (
              <button
                key={pf.key}
                type="button"
                onClick={() => setPlatformFilter(pf.key)}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  platformFilter === pf.key
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {pf.label}
              </button>
            ))}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadRuns()}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
          Refresh
        </button>
      </div>

      <div className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white">
        {loading ? (
          <div className="space-y-3 p-6">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-12 animate-pulse rounded bg-slate-100" />
            ))}
          </div>
        ) : filteredRuns.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-slate-500">
            No automation cycles match the selected platform filter.
          </div>
        ) : (
          filteredRuns.map((run) => {
            const expanded = expandedId === run.id;
            const platformLabel = run.platform === "INSTAGRAM" ? "Instagram" : "Facebook";
            const statusClass =
              run.status === "COMPLETED"
                ? "text-emerald-700"
                : run.status === "FAILED"
                  ? "text-red-700"
                  : run.status === "RUNNING"
                    ? "text-[#1D4ED8]"
                    : "text-amber-700";

            return (
              <div key={run.id}>
                <button
                  type="button"
                  onClick={() => setExpandedId(expanded ? null : run.id)}
                  className="flex w-full flex-col gap-2 px-5 py-4 text-left transition-colors hover:bg-slate-50 sm:flex-row sm:items-center sm:justify-between"
                  aria-expanded={expanded}
                >
                  <div className="flex items-center gap-3">
                    {expanded ? (
                      <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" aria-hidden="true" />
                    )}
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-semibold text-slate-900">{platformLabel}</span>
                        <span aria-hidden="true">·</span>
                        <span className={`font-semibold ${statusClass}`}>{run.status}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-medium text-slate-700">{run.trigger}</span>
                        <span aria-hidden="true">·</span>
                        <span className="text-slate-500">
                          {run.mode === "LIVE" ? "Live Graph API" : "Dry Run"}
                        </span>
                        {run.throttled && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-medium text-amber-700">Throttled</span>
                          </>
                        )}
                      </div>
                      <div className="mt-1 font-mono text-[11px] text-slate-500 tabular-nums">
                        {formatTimestamp(run.startedAt)} · Duration {formatDuration(run.durationMs)}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 pl-7 text-xs text-slate-600 sm:pl-0 tabular-nums font-mono">
                    <span>
                      Probed {run.probedCount}/{run.liveReels}
                    </span>
                    <span>Changed {run.changedCount}</span>
                    <span>Queued {run.newlyQueued}</span>
                    <span>Replied {run.answeredAndLiked}</span>
                    {run.viewsUpdated > 0 && <span>Views {run.viewsUpdated}</span>}
                  </div>
                </button>

                {expanded && (
                  <div className="border-t border-slate-100 bg-slate-50/70 px-6 py-4">
                    <div className="space-y-1.5">
                      {run.logs.map((entry, idx) => (
                        <div
                          key={`${run.id}_${idx}`}
                          className="flex flex-col gap-0.5 text-xs sm:flex-row sm:items-start sm:gap-3"
                        >
                          <span className="w-24 shrink-0 font-mono text-[11px] text-slate-400">
                            {entry.phase}
                          </span>
                          <span
                            className={
                              entry.level === "error"
                                ? "text-red-700"
                                : entry.level === "warn"
                                  ? "text-amber-700"
                                  : "text-slate-700"
                            }
                          >
                            {entry.message}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
