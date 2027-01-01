import { useState, useEffect, type FormEvent } from "react";
import { RotateCcw, RefreshCw, CheckCircle2, AlertCircle } from "lucide-react";
import type { AutomationSettings, EnvStatus, PlatformType } from "../shared/types";
import { api } from "../utils/api";

interface SettingsViewProps {
  onNotify: (msg: string, isError?: boolean) => void;
  onSettingsSaved: () => void;
}

export function SettingsView({ onNotify, onSettingsSaved }: SettingsViewProps) {
  const [settings, setSettings] = useState<AutomationSettings | null>(null);
  const [env, setEnv] = useState<EnvStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [rescanningPlatform, setRescanningPlatform] = useState<PlatformType | null>(null);

  useEffect(() => {
    api
      .getSettings()
      .then((res) => {
        setSettings(res.settings);
        setEnv(res.env);
      })
      .catch((err) => onNotify(err instanceof Error ? err.message : "Failed to load settings.", true));
  }, [onNotify]);

  if (!settings || !env) {
    return (
      <div className="space-y-4">
        <div className="h-44 animate-pulse rounded-lg bg-slate-200/70" />
        <div className="h-44 animate-pulse rounded-lg bg-slate-200/70" />
      </div>
    );
  }

  const update = <K extends keyof AutomationSettings>(key: K, value: AutomationSettings[K]) => {
    setSettings((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await api.saveSettings(settings);
      setSettings(res.settings);
      onSettingsSaved();
      const fbDesc = res.settings.autoRunEnabled
        ? `FB every ${res.settings.intervalMinutes}m`
        : "FB Manual";
      const igDesc = res.settings.igAutoRunEnabled
        ? `IG every ${res.settings.igIntervalMinutes}m (+${res.settings.igOffsetMinutes}m)`
        : "IG Manual";
      onNotify(`Settings saved (${fbDesc} · ${igDesc}).`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Failed to save settings.", true);
    } finally {
      setSaving(false);
    }
  };

  const handleResetDelta = async () => {
    setResetting(true);
    try {
      const res = await api.resetDelta();
      onSettingsSaved();
      onNotify(
        `Cleared ${res.clearedFingerprints} Reel delta fingerprint(s). Next cycle will re-seed baselines.`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Reset failed.", true);
    } finally {
      setResetting(false);
    }
  };

  const handleRescanAll = async (platform: PlatformType) => {
    setRescanningPlatform(platform);
    try {
      const res = await api.rescanAll(platform);
      onSettingsSaved();
      const label = platform === "INSTAGRAM" ? "Instagram" : "Facebook";
      onNotify(
        `Full ${label} rescan started — cleared ${res.clearedFingerprints} cached fingerprint(s).`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Could not start full rescan.", true);
    } finally {
      setRescanningPlatform(null);
    }
  };

  return (
    <form onSubmit={handleSave} className="space-y-6">
      {/* Staggered Facebook & Instagram Clock Schedules */}
      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-6 py-4">
          <h3 className="text-sm font-semibold text-slate-900">
            Staggered Clock Schedules (Facebook & Instagram)
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Facebook defaults to 00 / 30 marks (e.g. 10:00, 10:30), while Instagram uses an offset
            of +15 min so it runs smoothly at 10:15, 10:45, 11:15, 11:45 all day without overlap.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-5 p-6 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label htmlFor="setting-interval" className="block text-xs font-medium text-slate-700">
              Facebook Interval (minutes)
            </label>
            <input
              id="setting-interval"
              type="number"
              min={1}
              max={1440}
              value={settings.intervalMinutes}
              onChange={(e) => update("intervalMinutes", Number(e.target.value))}
              className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 tabular-nums focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <p className="mt-1 text-[11px] text-slate-500">Default: 30 min (:00, :30 all day)</p>
          </div>

          <div>
            <label htmlFor="setting-ig-interval" className="block text-xs font-medium text-slate-700">
              Instagram Interval (minutes)
            </label>
            <input
              id="setting-ig-interval"
              type="number"
              min={1}
              max={1440}
              value={settings.igIntervalMinutes}
              onChange={(e) => update("igIntervalMinutes", Number(e.target.value))}
              className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 tabular-nums focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <p className="mt-1 text-[11px] text-slate-500">Default: 30 min</p>
          </div>

          <div>
            <label htmlFor="setting-ig-offset" className="block text-xs font-medium text-slate-700">
              Instagram Offset (minutes)
            </label>
            <input
              id="setting-ig-offset"
              type="number"
              min={0}
              max={1439}
              value={settings.igOffsetMinutes}
              onChange={(e) => update("igOffsetMinutes", Number(e.target.value))}
              className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 tabular-nums focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <p className="mt-1 text-[11px] text-slate-500">Default: 15 min (:15, :45 all day)</p>
          </div>

          <div>
            <label htmlFor="setting-views-interval" className="block text-xs font-medium text-slate-700">
              Views Sync Interval (minutes)
            </label>
            <input
              id="setting-views-interval"
              type="number"
              min={5}
              max={1440}
              value={settings.viewsSyncIntervalMinutes}
              onChange={(e) => update("viewsSyncIntervalMinutes", Number(e.target.value))}
              className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 tabular-nums focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <p className="mt-1 text-[11px] text-slate-500">Throttled 3-tier insights refresh</p>
          </div>

          <div>
            <label htmlFor="setting-time-guard" className="block text-xs font-medium text-slate-700">
              Max Cycle Guard (minutes)
            </label>
            <input
              id="setting-time-guard"
              type="number"
              min={1}
              max={60}
              value={settings.executionTimeGuardMinutes}
              onChange={(e) => update("executionTimeGuardMinutes", Number(e.target.value))}
              className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 tabular-nums focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <p className="mt-1 text-[11px] text-slate-500">No 6-minute Apps Script cap</p>
          </div>

          <div className="sm:col-span-2 lg:col-span-3 flex flex-wrap gap-6 pt-1">
            <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={settings.autoRunEnabled}
                onChange={(e) => update("autoRunEnabled", e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 accent-[#1D4ED8]"
              />
              Facebook automatic clock schedule (:00, :30)
            </label>

            <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={settings.igAutoRunEnabled}
                onChange={(e) => update("igAutoRunEnabled", e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 accent-[#1D4ED8]"
              />
              Instagram automatic offset schedule (:15, :45)
            </label>

            <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={settings.onlyFirstRowPerMedia}
                onChange={(e) => update("onlyFirstRowPerMedia", e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 accent-[#1D4ED8]"
              />
              Export Views only on first row per Media ID
            </label>
          </div>
        </div>
      </section>

      {/* Graph API Delta Probe & Pacing */}
      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Delta Probe & Traffic Pacing</h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Tune Meta Graph API batch sizes and pacing delay to handle 370–5,000+ Reels smoothly.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleResetDelta}
              disabled={resetting || rescanningPlatform !== null}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
              {resetting ? "Clearing..." : "Reset Delta Cache"}
            </button>
            <button
              type="button"
              onClick={() => void handleRescanAll("FACEBOOK")}
              disabled={rescanningPlatform !== null || resetting}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-slate-500 ${rescanningPlatform === "FACEBOOK" ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              {rescanningPlatform === "FACEBOOK" ? "Starting FB..." : "Full FB Rescan"}
            </button>
            <button
              type="button"
              onClick={() => void handleRescanAll("INSTAGRAM")}
              disabled={rescanningPlatform !== null || resetting}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#1D4ED8] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#1E40AF] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${rescanningPlatform === "INSTAGRAM" ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              {rescanningPlatform === "INSTAGRAM" ? "Starting IG..." : "Full IG Rescan"}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-5 p-6 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label htmlFor="setting-probe-batch" className="block text-xs font-medium text-slate-700">
              Delta Probe Batch Size
            </label>
            <input
              id="setting-probe-batch"
              type="number"
              min={1}
              max={50}
              value={settings.deltaProbeBatchSize}
              onChange={(e) => update("deltaProbeBatchSize", Number(e.target.value))}
              className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 tabular-nums focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <p className="mt-1 text-[11px] text-slate-500">Max 50 Reels per Graph batch call</p>
          </div>

          <div>
            <label htmlFor="setting-max-probe" className="block text-xs font-medium text-slate-700">
              Max Reels Probed / Cycle
            </label>
            <input
              id="setting-max-probe"
              type="number"
              min={0}
              max={5000}
              value={settings.maxDeltaProbePerCycle}
              onChange={(e) => update("maxDeltaProbePerCycle", Number(e.target.value))}
              className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 tabular-nums focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <p className="mt-1 text-[11px] text-slate-500">0 probes ALL active Reels every cycle</p>
          </div>

          <div>
            <label htmlFor="setting-always-newest" className="block text-xs font-medium text-slate-700">
              Always Probe Newest N
            </label>
            <input
              id="setting-always-newest"
              type="number"
              min={0}
              max={2000}
              value={settings.alwaysProbeNewest}
              onChange={(e) => update("alwaysProbeNewest", Number(e.target.value))}
              className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 tabular-nums focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <p className="mt-1 text-[11px] text-slate-500">Only used when Max Reels Probed &gt; 0</p>
          </div>

          <div>
            <label htmlFor="setting-reply-chunk" className="block text-xs font-medium text-slate-700">
              Reply Chunk Size
            </label>
            <input
              id="setting-reply-chunk"
              type="number"
              min={1}
              max={25}
              value={settings.replyChunkSize}
              onChange={(e) => update("replyChunkSize", Number(e.target.value))}
              className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 tabular-nums focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <p className="mt-1 text-[11px] text-slate-500">10 replies + likes per batch POST</p>
          </div>

          <div>
            <label htmlFor="setting-delay-ms" className="block text-xs font-medium text-slate-700">
              Request Pacing Delay (ms)
            </label>
            <input
              id="setting-delay-ms"
              type="number"
              min={0}
              max={10000}
              step={50}
              value={settings.requestDelayMs}
              onChange={(e) => update("requestDelayMs", Number(e.target.value))}
              className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 tabular-nums focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <p className="mt-1 text-[11px] text-slate-500">Sleep between batch calls</p>
          </div>

          <div>
            <label htmlFor="setting-graph-version" className="block text-xs font-medium text-slate-700">
              Graph API Version
            </label>
            <input
              id="setting-graph-version"
              type="text"
              value={settings.graphApiVersion}
              onChange={(e) => update("graphApiVersion", e.target.value)}
              placeholder="v27.0"
              className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <p className="mt-1 text-[11px] text-slate-500">Format: v27.0</p>
          </div>

          <div className="sm:col-span-2 lg:col-span-3">
            <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={settings.dualFilterEnabled}
                onChange={(e) => update("dualFilterEnabled", e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 accent-[#1D4ED8]"
              />
              Enable dual-filter comment scrape (toplevel + stream)
            </label>
          </div>
        </div>
      </section>

      {/* Server Environment Status (Read-Only, Zero Secret Inputs) */}
      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-6 py-4">
          <h3 className="text-sm font-semibold text-slate-900">Server Environment Variables</h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Configure these variables in your server environment or Secrets panel. Tokens remain
            strictly server-side and are never entered or shown in the browser.
          </p>
        </div>

        <div className="divide-y divide-slate-100 px-6 text-xs">
          {[
            { name: "FB_PAGE_ID", ok: env.hasPageId, detail: env.hasPageId ? env.pageIdPreview : "Missing" },
            {
              name: "FB_PAGE_ACCESS_TOKEN",
              ok: env.hasFacebookToken,
              detail: env.hasFacebookToken ? "Configured" : "Missing",
            },
            {
              name: "IG_BUSINESS_ACCOUNT_ID",
              ok: env.hasInstagramAccount,
              detail: env.hasInstagramAccount
                ? `${env.igAccountIdPreview}${env.igUsername ? ` (@${env.igUsername})` : ""}`
                : "Auto-discovered on run",
            },
            {
              name: "IG_ACCESS_TOKEN",
              ok: env.hasInstagramToken,
              detail: env.hasInstagramToken ? "Configured" : "Missing",
            },
            {
              name: "GEMINI_API_KEY",
              ok: env.hasGeminiKey,
              detail: env.hasGeminiKey ? "Configured" : "Missing",
            },
          ].map((item) => (
            <div key={item.name} className="flex items-center justify-between py-3.5">
              <span className="font-mono text-slate-900">{item.name}</span>
              <span className="inline-flex items-center gap-1.5 font-medium">
                {item.ok ? (
                  <>
                    <CheckCircle2 className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                    <span className="text-emerald-700">{item.detail}</span>
                  </>
                ) : (
                  <>
                    <AlertCircle className="h-4 w-4 text-amber-600" aria-hidden="true" />
                    <span className="text-amber-700">{item.detail}</span>
                  </>
                )}
              </span>
            </div>
          ))}
          <div className="flex flex-col gap-1 py-3.5 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-slate-600">Active Gemini fallback order</span>
            <span className="font-mono text-[11px] text-slate-800">
              {(settings.geminiModels || []).join(" → ")}
            </span>
          </div>
        </div>
      </section>

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={saving}
          className="rounded-md bg-[#1D4ED8] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#1E40AF] disabled:opacity-50"
        >
          {saving ? "Saving Settings..." : "Save Settings"}
        </button>
      </div>
    </form>
  );
}
