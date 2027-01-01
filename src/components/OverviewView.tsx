import { useState, useEffect, type FormEvent } from "react";
import {
  Play,
  Pause,
  Eye,
  ArrowRight,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Loader2,
  Circle,
  Minus,
} from "lucide-react";
import type {
  AutomationRunRecord,
  DashboardSummary,
  PlatformType,
  RunLogEntry,
} from "../shared/types";
import { getUpcomingClockSlots } from "../shared/quizEvaluator";
import {
  formatCountdown,
  formatDuration,
  formatNumber,
  formatRelativeTime,
  formatTimestamp,
} from "../utils/api";

interface OverviewViewProps {
  summary: DashboardSummary;
  nowMs: number;
  runningAction: boolean;
  onRunNow: (platform: PlatformType) => void;
  onSyncViews: (platform: PlatformType) => void;
  onToggleScheduler: (enabled: boolean, platform: PlatformType) => void;
  onQuickSaveInterval: (
    minutes: number,
    platform: PlatformType,
    offsetMinutes?: number,
  ) => Promise<void>;
  onNavigate: (tab: "overview" | "reels" | "comments" | "runs" | "settings") => void;
}

const PRESET_INTERVALS = [15, 30, 45, 60, 120];

type StepPhase = RunLogEntry["phase"];

function getCycleSteps(
  platform: PlatformType,
  trigger?: AutomationRunRecord["trigger"],
): Array<{ phase: StepPhase; label: string; hint: string }> {
  if (trigger === "VIEWS_SYNC") {
    return [
      { phase: "VIEWS", label: "Fetch Total Views", hint: "post_media_view → video_insights → fallback" },
      { phase: "DONE", label: "Save & Schedule Next", hint: "Persist view counts & next clock mark" },
    ];
  }
  const isIg = platform === "INSTAGRAM";
  return [
    { phase: "INIT", label: "Initialize Cycle", hint: "Prepare queue & scheduler lock" },
    { phase: "CLEANUP", label: "Duplicates & Ready Reels", hint: "Dedupe Reels/comments & reactivate ready" },
    {
      phase: "SYNC",
      label: isIg ? "Link Instagram Reels" : "Sync New & AUTO_SYNC",
      hint: isIg
        ? "Match IG Reels to catalog by caption"
        : "Match new Facebook posts by description",
    },
    {
      phase: "DELTA_PROBE",
      label: "Delta Probe",
      hint: isIg
        ? "Check linked IG Reels for new activity"
        : "Check active Reels for new activity",
    },
    {
      phase: "SCRAPE",
      label: "Fetch Comments",
      hint: isIg ? "Paginated IG top-level comment scrape" : "Dual-filter top-level comment scrape",
    },
    {
      phase: "REPLY",
      label: isIg ? "AI Eval & IG Reply" : "AI Eval, Reply & Like",
      hint: isIg ? "Evaluate & post French IG replies" : "Evaluate & post French FB replies",
    },
    {
      phase: "VIEWS",
      label: "Refresh Views",
      hint: isIg ? "IG Reels play/view insights" : "3-tier Meta insights update",
    },
    { phase: "DONE", label: "Schedule Next Slot", hint: "Align next run to clock mark" },
  ];
}

function computeStepStates(
  run: AutomationRunRecord | null,
  isRunning: boolean,
  activePhase: string | null,
  platform: PlatformType,
) {
  const steps = getCycleSteps(platform, run?.trigger);
  const activeIdx = isRunning && activePhase ? steps.findIndex((s) => s.phase === activePhase) : -1;

  const evaluated = steps.map((step, idx) => {
    const logs = (run?.logs || []).filter((l) => l.phase === step.phase);
    const lastLog = logs.length > 0 ? logs[logs.length - 1] : null;
    const hasError = logs.some((l) => l.level === "error");
    const hasWarn = logs.some((l) => l.level === "warn");
    const isSkipped = Boolean(lastLog && /skipped/i.test(lastLog.message));

    let state: "done" | "running" | "warn" | "error" | "skipped" | "pending" = "pending";
    if (!run) {
      state = "pending";
    } else if (isRunning && idx === activeIdx) {
      state = "running";
    } else if (isRunning && activeIdx !== -1 && idx < activeIdx) {
      state = hasError ? "error" : isSkipped ? "skipped" : hasWarn ? "warn" : "done";
    } else if (hasError) {
      state = "error";
    } else if (logs.length > 0) {
      state = isSkipped ? "skipped" : hasWarn ? "warn" : "done";
    } else if (!isRunning && run.status === "COMPLETED") {
      state = "skipped";
    } else if (!isRunning && run.status === "FAILED" && idx > activeIdx) {
      state = "pending";
    }

    return { ...step, state, lastLog };
  });

  const finishedCount = evaluated.filter((s) =>
    ["done", "warn", "skipped", "error"].includes(s.state),
  ).length;
  const pct = evaluated.length > 0 ? Math.round((finishedCount / evaluated.length) * 100) : 0;

  return { evaluated, finishedCount, totalSteps: evaluated.length, pct };
}

export function OverviewView({
  summary,
  nowMs,
  runningAction,
  onRunNow,
  onSyncViews,
  onToggleScheduler,
  onQuickSaveInterval,
  onNavigate,
}: OverviewViewProps) {
  const [fbIntervalDraft, setFbIntervalDraft] = useState(String(summary.settings.intervalMinutes));
  const [igIntervalDraft, setIgIntervalDraft] = useState(
    String(summary.settings.igIntervalMinutes),
  );
  const [igOffsetDraft, setIgOffsetDraft] = useState(String(summary.settings.igOffsetMinutes));
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [tracePlatform, setTracePlatform] = useState<PlatformType>("FACEBOOK");

  useEffect(() => {
    setFbIntervalDraft(String(summary.settings.intervalMinutes));
  }, [summary.settings.intervalMinutes]);

  useEffect(() => {
    setIgIntervalDraft(String(summary.settings.igIntervalMinutes));
    setIgOffsetDraft(String(summary.settings.igOffsetMinutes));
  }, [summary.settings.igIntervalMinutes, summary.settings.igOffsetMinutes]);

  useEffect(() => {
    if (summary.scheduler.isRunning && summary.scheduler.currentPlatform) {
      setTracePlatform(summary.scheduler.currentPlatform);
    }
  }, [summary.scheduler.isRunning, summary.scheduler.currentPlatform]);

  const handleSaveSchedule = async (e: FormEvent) => {
    e.preventDefault();
    const parsedFb = Math.max(1, Math.min(1440, Math.round(Number(fbIntervalDraft) || 30)));
    const parsedIg = Math.max(1, Math.min(1440, Math.round(Number(igIntervalDraft) || 30)));
    const parsedOffset = Math.max(0, Math.min(1439, Math.round(Number(igOffsetDraft) || 0)));
    setFbIntervalDraft(String(parsedFb));
    setIgIntervalDraft(String(parsedIg));
    setIgOffsetDraft(String(parsedOffset));
    setSavingSchedule(true);
    try {
      await onQuickSaveInterval(parsedFb, "FACEBOOK");
      await onQuickSaveInterval(parsedIg, "INSTAGRAM", parsedOffset);
    } finally {
      setSavingSchedule(false);
    }
  };

  const { scheduler, env, latestRun, latestIgRun } = summary;
  const isBusy = scheduler.isRunning || runningAction;
  const fbRunning = scheduler.isRunning && (scheduler.currentPlatform || "FACEBOOK") === "FACEBOOK";
  const igRunning = scheduler.isRunning && scheduler.currentPlatform === "INSTAGRAM";

  const fbCountdown = fbRunning
    ? `Running (${scheduler.currentPhase || "INIT"})`
    : scheduler.autoRunEnabled
      ? formatCountdown(scheduler.nextRunAt, nowMs)
      : "Manual";

  const igCountdown = igRunning
    ? `Running (${scheduler.currentPhase || "INIT"})`
    : scheduler.igAutoRunEnabled
      ? formatCountdown(scheduler.igNextRunAt, nowMs)
      : "Manual";

  const fbUpcomingMarks = getUpcomingClockSlots(nowMs, summary.settings.intervalMinutes, 3, 0).map(
    (ms) =>
      new Date(ms).toLocaleTimeString("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }),
  );

  const igUpcomingMarks = getUpcomingClockSlots(
    nowMs,
    summary.settings.igIntervalMinutes,
    3,
    summary.settings.igOffsetMinutes,
  ).map((ms) =>
    new Date(ms).toLocaleTimeString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }),
  );

  const activeTraceRun =
    tracePlatform === "INSTAGRAM" ? latestIgRun : latestRun;
  const traceIsRunning =
    scheduler.isRunning && (scheduler.currentPlatform || "FACEBOOK") === tracePlatform;
  const stepProgress = computeStepStates(
    activeTraceRun,
    traceIsRunning,
    traceIsRunning ? scheduler.currentPhase : null,
    tracePlatform,
  );

  return (
    <div className="space-y-6">
      {/* Primary Staggered Dual-Platform Scheduler Panel */}
      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-6 py-3.5 text-xs text-slate-500">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-slate-900">Staggered Automation Schedule</span>
            <span aria-hidden="true">·</span>
            <span>
              FB {env.mode === "LIVE" ? "Live Graph API" : "Dry Run"}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              IG{" "}
              {env.igMode === "LIVE"
                ? env.igUsername
                  ? `@${env.igUsername}`
                  : "Live Graph API"
                : "Dry Run"}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">Graph {env.graphApiVersion}</span>
          </div>
          <span className="text-slate-500">
            Views synced:{" "}
            <strong className="font-medium text-slate-700 tabular-nums">
              {formatRelativeTime(scheduler.lastViewsSyncAt, nowMs)}
            </strong>
          </span>
        </div>

        <div className="grid grid-cols-1 divide-y divide-slate-200 lg:grid-cols-2 lg:divide-x lg:divide-y-0">
          {/* Facebook Schedule (:00 / :30) */}
          <div className="flex flex-col justify-between gap-4 p-6">
            <div>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-900">Facebook Reels (:00 / :30)</span>
                <span
                  className={
                    fbRunning
                      ? "font-medium text-[#1D4ED8]"
                      : scheduler.autoRunEnabled
                        ? "font-medium text-emerald-700"
                        : "font-medium text-amber-700"
                  }
                >
                  {fbRunning
                    ? "Running now"
                    : scheduler.autoRunEnabled
                      ? "Clock active"
                      : "Manual (stopped)"}
                </span>
              </div>

              <div className="mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-1">
                <h2
                  className="font-mono text-2xl font-semibold tracking-tight text-slate-900 tabular-nums"
                  data-testid="scheduler-countdown"
                >
                  {fbCountdown}
                </h2>
                <p className="text-xs text-slate-600">
                  {fbRunning
                    ? "Next slot aligns once finished."
                    : scheduler.autoRunEnabled
                      ? `Every ${scheduler.intervalMinutes}m · next: ${fbUpcomingMarks.join(", ")}`
                      : "Automatic schedule paused — run manually anytime"}
                </p>
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                <span>
                  Last run:{" "}
                  <strong className="font-medium text-slate-700 tabular-nums">
                    {formatRelativeTime(scheduler.lastRunFinishedAt, nowMs)}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Next:{" "}
                  <strong className="font-mono font-medium text-slate-700 tabular-nums">
                    {scheduler.autoRunEnabled && scheduler.nextRunAt
                      ? formatTimestamp(scheduler.nextRunAt)
                      : "Stopped"}
                  </strong>
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="Facebook scheduler mode"
                className="inline-flex items-center rounded-md border border-slate-200 bg-slate-100 p-0.5 shrink-0"
              >
                <button
                  type="button"
                  aria-pressed={scheduler.autoRunEnabled}
                  onClick={() => {
                    if (!scheduler.autoRunEnabled) onToggleScheduler(true, "FACEBOOK");
                  }}
                  className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    scheduler.autoRunEnabled
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <Play
                    className={`h-3 w-3 ${scheduler.autoRunEnabled ? "text-emerald-700" : "text-slate-400"}`}
                    aria-hidden="true"
                  />
                  Auto
                </button>
                <button
                  type="button"
                  aria-pressed={!scheduler.autoRunEnabled}
                  onClick={() => {
                    if (scheduler.autoRunEnabled) onToggleScheduler(false, "FACEBOOK");
                  }}
                  className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    !scheduler.autoRunEnabled
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <Pause
                    className={`h-3 w-3 ${!scheduler.autoRunEnabled ? "text-amber-700" : "text-slate-400"}`}
                    aria-hidden="true"
                  />
                  Manual
                </button>
              </div>

              <button
                type="button"
                onClick={() => onSyncViews("FACEBOOK")}
                disabled={isBusy}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Eye className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                Sync Views
              </button>

              <button
                type="button"
                onClick={() => onRunNow("FACEBOOK")}
                disabled={isBusy}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#1D4ED8] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#1E40AF] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                {fbRunning ? "Running FB..." : "Run Facebook"}
              </button>
            </div>
          </div>

          {/* Instagram Schedule (:15 / :45) */}
          <div className="flex flex-col justify-between gap-4 p-6">
            <div>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-900">
                  Instagram Reels (+{scheduler.igOffsetMinutes}m offset · :15 / :45)
                </span>
                <span
                  className={
                    igRunning
                      ? "font-medium text-[#1D4ED8]"
                      : scheduler.igAutoRunEnabled
                        ? "font-medium text-emerald-700"
                        : "font-medium text-amber-700"
                  }
                >
                  {igRunning
                    ? "Running now"
                    : scheduler.igAutoRunEnabled
                      ? "Clock active"
                      : "Manual (stopped)"}
                </span>
              </div>

              <div className="mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-1">
                <h2
                  className="font-mono text-2xl font-semibold tracking-tight text-slate-900 tabular-nums"
                  data-testid="ig-scheduler-countdown"
                >
                  {igCountdown}
                </h2>
                <p className="text-xs text-slate-600">
                  {igRunning
                    ? "Next IG slot aligns once finished."
                    : scheduler.igAutoRunEnabled
                      ? `Every ${scheduler.igIntervalMinutes}m (+${scheduler.igOffsetMinutes}m) · next: ${igUpcomingMarks.join(", ")}`
                      : "Instagram automatic schedule paused — run manually anytime"}
                </p>
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                <span>
                  Last run:{" "}
                  <strong className="font-medium text-slate-700 tabular-nums">
                    {formatRelativeTime(scheduler.igLastRunFinishedAt, nowMs)}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Next:{" "}
                  <strong className="font-mono font-medium text-slate-700 tabular-nums">
                    {scheduler.igAutoRunEnabled && scheduler.igNextRunAt
                      ? formatTimestamp(scheduler.igNextRunAt)
                      : "Stopped"}
                  </strong>
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="Instagram scheduler mode"
                className="inline-flex items-center rounded-md border border-slate-200 bg-slate-100 p-0.5 shrink-0"
              >
                <button
                  type="button"
                  aria-pressed={scheduler.igAutoRunEnabled}
                  onClick={() => {
                    if (!scheduler.igAutoRunEnabled) onToggleScheduler(true, "INSTAGRAM");
                  }}
                  className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    scheduler.igAutoRunEnabled
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <Play
                    className={`h-3 w-3 ${scheduler.igAutoRunEnabled ? "text-emerald-700" : "text-slate-400"}`}
                    aria-hidden="true"
                  />
                  Auto
                </button>
                <button
                  type="button"
                  aria-pressed={!scheduler.igAutoRunEnabled}
                  onClick={() => {
                    if (scheduler.igAutoRunEnabled) onToggleScheduler(false, "INSTAGRAM");
                  }}
                  className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    !scheduler.igAutoRunEnabled
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <Pause
                    className={`h-3 w-3 ${!scheduler.igAutoRunEnabled ? "text-amber-700" : "text-slate-400"}`}
                    aria-hidden="true"
                  />
                  Manual
                </button>
              </div>

              <button
                type="button"
                onClick={() => onRunNow("INSTAGRAM")}
                disabled={isBusy}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-900 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Play className="h-3.5 w-3.5 text-[#1D4ED8]" aria-hidden="true" />
                {igRunning ? "Running IG..." : "Run Instagram"}
              </button>
            </div>
          </div>
        </div>

        {/* Inline Staggered Clock Schedule Strip */}
        <form
          onSubmit={handleSaveSchedule}
          className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 bg-slate-50/70 px-6 py-3.5"
        >
          <div className="flex flex-wrap items-center gap-3">
            <label htmlFor="quick-fb-interval" className="text-xs font-medium text-slate-700">
              FB every
            </label>
            <input
              id="quick-fb-interval"
              type="number"
              min={1}
              max={1440}
              value={fbIntervalDraft}
              onChange={(e) => setFbIntervalDraft(e.target.value)}
              className="w-16 rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 tabular-nums focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <span className="text-xs text-slate-500">m</span>

            <label htmlFor="quick-ig-interval" className="ml-2 text-xs font-medium text-slate-700">
              IG every
            </label>
            <input
              id="quick-ig-interval"
              type="number"
              min={1}
              max={1440}
              value={igIntervalDraft}
              onChange={(e) => setIgIntervalDraft(e.target.value)}
              className="w-16 rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 tabular-nums focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <span className="text-xs text-slate-500">m +</span>
            <input
              id="quick-ig-offset"
              aria-label="Instagram offset minutes"
              type="number"
              min={0}
              max={1439}
              value={igOffsetDraft}
              onChange={(e) => setIgOffsetDraft(e.target.value)}
              className="w-16 rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 tabular-nums focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <span className="text-xs text-slate-500">m offset</span>

            <button
              type="submit"
              disabled={savingSchedule}
              className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {savingSchedule ? "Saving..." : "Save Schedule"}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs text-slate-500">FB presets:</span>
            {PRESET_INTERVALS.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setFbIntervalDraft(String(m));
                  void onQuickSaveInterval(m, "FACEBOOK");
                }}
                className={`rounded-md px-2.5 py-1 font-mono text-xs tabular-nums transition-colors ${
                  summary.settings.intervalMinutes === m
                    ? "bg-[#1D4ED8] text-white"
                    : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                }`}
              >
                {m >= 60 && m % 60 === 0 ? `${m / 60}h` : `${m}m`}
              </button>
            ))}
          </div>
        </form>
      </section>

      {/* 4-Column Flat KPI Strip */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Live Reels Tracked</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {formatNumber(summary.liveReels)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {summary.igLinkedReels} IG linked · {summary.placeholderReels} auto-sync
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Pending Queue</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {formatNumber(summary.pendingCount)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {summary.errorCount} reply error(s) · {summary.ignoredCount} ignored
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Replies Sent</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {formatNumber(summary.repliedCount)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {summary.fbCommentsCount} FB · {summary.igCommentsCount} IG ({summary.correctCount} ok /{" "}
            {summary.wrongCount} wrong)
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Cumulative Views</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {formatNumber(summary.totalViews)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {summary.deltaFingerprintsCount} cached delta fingerprint(s)
          </p>
        </div>
      </section>

      {/* Step-by-Step Live Cycle Progress */}
      <section className="rounded-lg border border-slate-200 bg-white" aria-label="Cycle progress step by step">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-sm font-semibold text-slate-900">Cycle Progress</h3>
            <div className="flex items-center gap-1 rounded-md border border-slate-200 bg-slate-100 p-0.5">
              {(["FACEBOOK", "INSTAGRAM"] as PlatformType[]).map((plat) => (
                <button
                  key={plat}
                  type="button"
                  onClick={() => setTracePlatform(plat)}
                  className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    tracePlatform === plat
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {plat === "INSTAGRAM" ? "Instagram" : "Facebook"}
                </button>
              ))}
            </div>
            <span className="text-xs text-slate-500">
              {traceIsRunning
                ? `Active phase: ${scheduler.currentPhase || "INIT"}`
                : activeTraceRun
                  ? `${activeTraceRun.status} (${activeTraceRun.trigger})`
                  : "Waiting for first cycle"}
            </span>
          </div>
          <span className="font-mono text-xs font-medium text-slate-700 tabular-nums">
            {stepProgress.finishedCount} / {stepProgress.totalSteps} steps ({stepProgress.pct}%)
          </span>
        </div>

        <div className="h-1 w-full bg-slate-100">
          <div
            className={`h-full transition-all duration-300 ${
              traceIsRunning
                ? "bg-[#1D4ED8]"
                : activeTraceRun?.status === "FAILED"
                  ? "bg-red-600"
                  : activeTraceRun?.status === "PARTIAL"
                    ? "bg-amber-500"
                    : "bg-emerald-600"
            }`}
            style={{ width: `${stepProgress.pct}%` }}
          />
        </div>

        <ol className="grid grid-cols-1 divide-y divide-slate-100 sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4">
          {stepProgress.evaluated.map((step, idx) => (
            <li
              key={step.phase}
              className={`flex items-start gap-3 p-4 sm:border-b sm:border-slate-100 ${
                idx % 2 === 0 ? "sm:border-r" : ""
              } lg:border-r lg:[&:nth-child(4n)]:border-r-0 ${
                step.state === "running" ? "bg-blue-50/50" : ""
              }`}
            >
              <div className="mt-0.5 shrink-0">
                {step.state === "running" ? (
                  <Loader2 className="h-4 w-4 animate-spin text-[#1D4ED8]" aria-label="Running" />
                ) : step.state === "done" ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-700" aria-label="Completed" />
                ) : step.state === "warn" ? (
                  <AlertTriangle className="h-4 w-4 text-amber-600" aria-label="Warning" />
                ) : step.state === "error" ? (
                  <AlertCircle className="h-4 w-4 text-red-600" aria-label="Error" />
                ) : step.state === "skipped" ? (
                  <Minus className="h-4 w-4 text-slate-400" aria-label="Skipped" />
                ) : (
                  <Circle className="h-4 w-4 text-slate-300" aria-label="Pending" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-semibold text-slate-900">
                    {idx + 1}. {step.label}
                  </span>
                  <span className="font-mono text-[10px] uppercase tracking-wide text-slate-400 shrink-0">
                    {step.state === "running"
                      ? "active"
                      : step.state === "done"
                        ? "ok"
                        : step.state}
                  </span>
                </div>
                <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-500">
                  {step.lastLog ? step.lastLog.message : step.hint}
                </p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      {/* 2-Column Split: Latest Execution + Environment Readiness */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="rounded-lg border border-slate-200 bg-white lg:col-span-2">
          <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Latest {tracePlatform === "INSTAGRAM" ? "Instagram" : "Facebook"} Cycle Trace
            </h3>
            <button
              type="button"
              onClick={() => onNavigate("runs")}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap shrink-0"
            >
              View all runs
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {activeTraceRun ? (
            <div className="p-6">
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`font-semibold ${
                      activeTraceRun.status === "COMPLETED"
                        ? "text-emerald-700"
                        : activeTraceRun.status === "FAILED"
                          ? "text-red-700"
                          : "text-amber-700"
                    }`}
                  >
                    {activeTraceRun.status}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{activeTraceRun.trigger}</span>
                  <span aria-hidden="true">·</span>
                  <span>{activeTraceRun.mode === "LIVE" ? "Live Graph API" : "Dry Run"}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{formatTimestamp(activeTraceRun.startedAt)}</span>
                </div>
                <span className="font-mono tabular-nums text-slate-500">
                  {formatDuration(activeTraceRun.durationMs)}
                </span>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-4 border-y border-slate-100 py-4 sm:grid-cols-4">
                <div>
                  <p className="text-xs text-slate-500">Probed</p>
                  <p className="mt-1 font-mono text-base font-semibold text-slate-900 tabular-nums">
                    {activeTraceRun.probedCount} / {activeTraceRun.liveReels}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Changed</p>
                  <p className="mt-1 font-mono text-base font-semibold text-slate-900 tabular-nums">
                    {activeTraceRun.changedCount}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Queued</p>
                  <p className="mt-1 font-mono text-base font-semibold text-slate-900 tabular-nums">
                    {activeTraceRun.newlyQueued}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Replied</p>
                  <p className="mt-1 font-mono text-base font-semibold text-slate-900 tabular-nums">
                    {activeTraceRun.answeredAndLiked}
                  </p>
                </div>
              </div>

              <div className="mt-4 space-y-2">
                {activeTraceRun.logs.slice(-5).map((entry, idx) => (
                  <div
                    key={`${entry.timestamp}_${idx}`}
                    className="flex items-start gap-3 text-xs leading-relaxed"
                  >
                    <span className="w-24 shrink-0 font-mono text-slate-400">{entry.phase}</span>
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
          ) : (
            <div className="p-8 text-center text-sm text-slate-500">
              No {tracePlatform === "INSTAGRAM" ? "Instagram" : "Facebook"} cycles have executed yet.
            </div>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-6 py-4">
            <h3 className="text-sm font-semibold text-slate-900">Server Connections</h3>
          </div>
          <div className="divide-y divide-slate-100 px-6">
            <div className="flex items-center justify-between py-3.5">
              <div>
                <p className="text-sm font-medium text-slate-900">Facebook Page ID</p>
                <p className="mt-0.5 font-mono text-xs text-slate-500">
                  {env.hasPageId ? env.pageIdPreview : "FB_PAGE_ID not set"}
                </p>
              </div>
              {env.hasPageId ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" aria-label="Configured" />
              ) : (
                <AlertCircle className="h-4 w-4 text-amber-600 shrink-0" aria-label="Missing" />
              )}
            </div>

            <div className="flex items-center justify-between py-3.5">
              <div>
                <p className="text-sm font-medium text-slate-900">Facebook Page Token</p>
                <p className="mt-0.5 font-mono text-xs text-slate-500">
                  {env.hasFacebookToken ? "Configured on server" : "FB_PAGE_ACCESS_TOKEN not set"}
                </p>
              </div>
              {env.hasFacebookToken ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" aria-label="Configured" />
              ) : (
                <AlertCircle className="h-4 w-4 text-amber-600 shrink-0" aria-label="Missing" />
              )}
            </div>

            <div className="flex items-center justify-between py-3.5">
              <div>
                <p className="text-sm font-medium text-slate-900">Instagram Account</p>
                <p className="mt-0.5 font-mono text-xs text-slate-500">
                  {env.hasInstagramAccount
                    ? `${env.igAccountIdPreview}${env.igUsername ? ` · @${env.igUsername}` : ""}`
                    : "Auto-discovered on run"}
                </p>
              </div>
              {env.hasInstagramAccount ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" aria-label="Configured" />
              ) : (
                <AlertCircle className="h-4 w-4 text-amber-600 shrink-0" aria-label="Pending" />
              )}
            </div>

            <div className="flex items-center justify-between py-3.5">
              <div>
                <p className="text-sm font-medium text-slate-900">Instagram Token</p>
                <p className="mt-0.5 font-mono text-xs text-slate-500">
                  {env.hasInstagramToken ? "Configured on server" : "IG_ACCESS_TOKEN not set"}
                </p>
              </div>
              {env.hasInstagramToken ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" aria-label="Configured" />
              ) : (
                <AlertCircle className="h-4 w-4 text-amber-600 shrink-0" aria-label="Missing" />
              )}
            </div>

            <div className="flex items-center justify-between py-3.5">
              <div>
                <p className="text-sm font-medium text-slate-900">Gemini AI Key</p>
                <p className="mt-0.5 font-mono text-xs text-slate-500">
                  {env.hasGeminiKey ? "Configured on server" : "GEMINI_API_KEY not set"}
                </p>
              </div>
              {env.hasGeminiKey ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" aria-label="Configured" />
              ) : (
                <AlertCircle className="h-4 w-4 text-amber-600 shrink-0" aria-label="Missing" />
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
