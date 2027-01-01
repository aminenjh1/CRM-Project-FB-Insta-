import { useState, useEffect, useCallback, useRef } from "react";
import {
  LayoutDashboard,
  Film,
  MessageSquare,
  History,
  Settings,
  Upload,
  Play,
  Menu,
  X,
} from "lucide-react";
import type { DashboardSummary, PlatformType } from "./shared/types";
import { api } from "./utils/api";
import { OverviewView } from "./components/OverviewView";
import { ReelsView } from "./components/ReelsView";
import { CommentsView } from "./components/CommentsView";
import { RunsView } from "./components/RunsView";
import { SettingsView } from "./components/SettingsView";
import { ImportExcelModal } from "./components/ImportExcelModal";

type TabKey = "overview" | "reels" | "comments" | "runs" | "settings";

const NAV_ITEMS: Array<{ key: TabKey; label: string; icon: typeof LayoutDashboard }> = [
  { key: "overview", label: "Overview", icon: LayoutDashboard },
  { key: "reels", label: "Reels Catalog", icon: Film },
  { key: "comments", label: "Comments Log", icon: MessageSquare },
  { key: "runs", label: "Run History", icon: History },
  { key: "settings", label: "Settings", icon: Settings },
];

const TAB_TITLES: Record<TabKey, string> = {
  overview: "Overview",
  reels: "Reels Catalog",
  comments: "Comments Log",
  runs: "Run History",
  settings: "Settings",
};

export default function App() {
  const [activeTab, setActiveTab] = useState<TabKey>("overview");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [runningAction, setRunningAction] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [refreshToken, setRefreshToken] = useState(0);
  const [notice, setNotice] = useState<{ text: string; isError?: boolean } | null>(null);
  const runningMetaRef = useRef<{ isRunning: boolean; platform: PlatformType | null }>({
    isRunning: false,
    platform: null,
  });

  const showNotice = useCallback((text: string, isError = false) => {
    setNotice({ text, isError });
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  const fetchSummary = useCallback(async () => {
    try {
      const data = await api.getDashboard();
      setSummary(data);
      setLoadError(null);
      if (runningMetaRef.current.isRunning && !data.scheduler.isRunning) {
        setRefreshToken((n) => n + 1);
        const lastPlatform = runningMetaRef.current.platform;
        const latest =
          lastPlatform === "INSTAGRAM" ? data.latestIgRun || data.latestRun : data.latestRun;
        if (latest) {
          const platformLabel = latest.platform === "INSTAGRAM" ? "Instagram" : "Facebook";
          showNotice(
            `${platformLabel} cycle finished (${latest.status}): probed ${latest.probedCount} Reels, replied ${latest.answeredAndLiked}, ${data.pendingCount} pending.`,
            latest.status === "FAILED",
          );
        }
      }
      runningMetaRef.current = {
        isRunning: data.scheduler.isRunning,
        platform: data.scheduler.currentPlatform || runningMetaRef.current.platform,
      };
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not reach automation server.");
    }
  }, [showNotice]);

  useEffect(() => {
    void fetchSummary();
  }, [fetchSummary]);

  const isCycleRunning = Boolean(summary?.scheduler.isRunning);
  useEffect(() => {
    const pollMs = isCycleRunning ? 1200 : 5000;
    const poll = setInterval(() => {
      void fetchSummary();
    }, pollMs);
    return () => clearInterval(poll);
  }, [fetchSummary, isCycleRunning]);

  useEffect(() => {
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  const handleDataChanged = useCallback(() => {
    setRefreshToken((n) => n + 1);
    void fetchSummary();
  }, [fetchSummary]);

  const handleRunNow = async (platform: PlatformType = "FACEBOOK") => {
    setRunningAction(true);
    try {
      const res = await api.runNow(platform);
      if (res.summary) setSummary(res.summary);
      runningMetaRef.current = { isRunning: true, platform };
      const label = platform === "INSTAGRAM" ? "Instagram" : "Facebook";
      showNotice(`${label} cycle started — following progress step by step.`);
      void fetchSummary();
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Could not start cycle.", true);
    } finally {
      setRunningAction(false);
    }
  };

  const handleSyncViews = async (platform: PlatformType = "FACEBOOK") => {
    setRunningAction(true);
    try {
      const res = await api.syncViews(platform);
      if (res.summary) setSummary(res.summary);
      runningMetaRef.current = { isRunning: true, platform };
      const label = platform === "INSTAGRAM" ? "Instagram" : "Facebook";
      showNotice(`${label} views sync started — following progress step by step.`);
      void fetchSummary();
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Could not sync views.", true);
    } finally {
      setRunningAction(false);
    }
  };

  const handleToggleScheduler = async (enabled: boolean, platform: PlatformType = "FACEBOOK") => {
    try {
      await api.toggleScheduler(enabled, platform);
      await fetchSummary();
      const label = platform === "INSTAGRAM" ? "Instagram" : "Facebook";
      showNotice(
        enabled
          ? `${label} automatic clock schedule started — runs on the clock all day.`
          : `${label} switched to Manual mode — automatic schedule stopped.`,
      );
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Could not update scheduler.", true);
    }
  };

  const handleQuickSaveInterval = async (
    minutes: number,
    platform: PlatformType = "FACEBOOK",
    offsetMinutes?: number,
  ) => {
    try {
      if (platform === "INSTAGRAM") {
        await api.saveSettings({
          igIntervalMinutes: minutes,
          ...(typeof offsetMinutes === "number" ? { igOffsetMinutes: offsetMinutes } : {}),
        });
        await fetchSummary();
        const offsetText =
          typeof offsetMinutes === "number" ? ` (+${offsetMinutes}m offset)` : "";
        showNotice(`Instagram schedule updated to every ${minutes}m${offsetText} all day.`);
      } else {
        await api.saveSettings({ intervalMinutes: minutes });
        await fetchSummary();
        showNotice(`Facebook schedule updated to every ${minutes} minutes on the clock (24/7).`);
      }
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Could not save interval.", true);
    }
  };

  const selectTab = (tab: TabKey) => {
    setActiveTab(tab);
    setMobileMenuOpen(false);
  };

  const runningPlatformLabel =
    summary?.scheduler.currentPlatform === "INSTAGRAM" ? "Running IG..." : "Running FB...";

  return (
    <div className="flex min-h-screen bg-[#F7F8FA] text-slate-900">
      {/* Mobile Sidebar Overlay */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/40 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-60 flex-col border-r border-slate-200 bg-white transition-transform lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 shrink-0 ${
          mobileMenuOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5">
          <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            QuizLab Défi
          </span>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden"
            aria-label="Close navigation menu"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 p-3" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => selectTab(item.key)}
                className={`flex w-full items-center justify-between rounded-md px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? "bg-blue-50 text-[#1D4ED8]"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
                aria-current={active ? "page" : undefined}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {item.label}
                </span>
                {item.key === "comments" && summary && summary.pendingCount > 0 && (
                  <span className="font-mono text-xs text-[#1D4ED8] tabular-nums">
                    {summary.pendingCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="space-y-1.5 border-t border-slate-200 px-5 py-4 text-xs text-slate-500">
          <div className="flex items-center justify-between">
            <span>Facebook</span>
            <strong className="font-mono font-medium text-slate-900 tabular-nums">
              {!summary
                ? "Every 30m"
                : summary.settings.autoRunEnabled
                  ? `Every ${summary.settings.intervalMinutes}m`
                  : "Manual"}
            </strong>
          </div>
          <div className="flex items-center justify-between">
            <span>Instagram</span>
            <strong className="font-mono font-medium text-slate-900 tabular-nums">
              {!summary
                ? "Every 30m (+15)"
                : summary.settings.igAutoRunEnabled
                  ? `${summary.settings.igIntervalMinutes}m (+${summary.settings.igOffsetMinutes}m)`
                  : "Manual"}
            </strong>
          </div>
          <div className="flex items-center justify-between">
            <span>Catalog</span>
            <strong className="font-mono font-medium text-slate-900 tabular-nums">
              {summary ? `${summary.liveReels} FB · ${summary.igLinkedReels} IG` : "—"}
            </strong>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-md p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
              aria-label="Open navigation menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="hidden text-slate-400 sm:inline whitespace-nowrap">Automation</span>
              <span className="hidden text-slate-300 sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="truncate font-semibold text-slate-900 whitespace-nowrap">
                {TAB_TITLES[activeTab]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="hidden items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 sm:inline-flex whitespace-nowrap shrink-0"
            >
              <Upload className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
              Import Excel
            </button>
            <button
              type="button"
              onClick={() => void handleRunNow("FACEBOOK")}
              disabled={runningAction || Boolean(summary?.scheduler.isRunning)}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#1D4ED8] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-[#1E40AF] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              {runningAction || summary?.scheduler.isRunning ? runningPlatformLabel : "Run Facebook"}
            </button>
          </div>
        </header>

        {/* Notice Banner */}
        {notice && (
          <div
            role="status"
            className={`mx-4 mt-4 flex items-center justify-between gap-4 rounded-md border px-4 py-2.5 text-sm sm:mx-6 lg:mx-8 ${
              notice.isError
                ? "border-red-200 bg-red-50 text-red-800"
                : "border-blue-200 bg-blue-50 text-slate-900"
            }`}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-xs font-medium text-slate-600 hover:text-slate-900 shrink-0"
              aria-label="Dismiss message"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Viewport */}
        <main className="mx-auto w-full max-w-[1400px] flex-1 p-4 sm:p-6 lg:p-8">
          {loadError ? (
            <div className="rounded-lg border border-red-200 bg-white p-8 text-center">
              <p className="text-sm font-medium text-red-800">{loadError}</p>
              <button
                type="button"
                onClick={() => void fetchSummary()}
                className="mt-4 rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
              >
                Retry Connection
              </button>
            </div>
          ) : !summary ? (
            <div className="space-y-4">
              <div className="h-40 animate-pulse rounded-lg bg-slate-200/70" />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-24 animate-pulse rounded-lg bg-slate-200/70" />
                ))}
              </div>
            </div>
          ) : activeTab === "overview" ? (
            <OverviewView
              summary={summary}
              nowMs={nowMs}
              runningAction={runningAction}
              onRunNow={(platform) => void handleRunNow(platform)}
              onSyncViews={(platform) => void handleSyncViews(platform)}
              onToggleScheduler={(enabled, platform) =>
                void handleToggleScheduler(enabled, platform)
              }
              onQuickSaveInterval={handleQuickSaveInterval}
              onNavigate={selectTab}
            />
          ) : activeTab === "reels" ? (
            <ReelsView
              onOpenImport={() => setImportOpen(true)}
              onNotify={showNotice}
              onDataChanged={handleDataChanged}
              refreshToken={refreshToken}
            />
          ) : activeTab === "comments" ? (
            <CommentsView
              onNotify={showNotice}
              onDataChanged={handleDataChanged}
              refreshToken={refreshToken}
            />
          ) : activeTab === "runs" ? (
            <RunsView onNotify={showNotice} refreshToken={refreshToken} />
          ) : (
            <SettingsView onNotify={showNotice} onSettingsSaved={handleDataChanged} />
          )}
        </main>
      </div>

      <ImportExcelModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={(msg) => {
          showNotice(msg);
          handleDataChanged();
        }}
      />
    </div>
  );
}
