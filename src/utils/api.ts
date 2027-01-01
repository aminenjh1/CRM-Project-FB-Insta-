import type {
  AutomationRunRecord,
  AutomationSettings,
  DashboardSummary,
  EnvStatus,
  PlatformType,
  ProcessedCommentRecord,
  ReelRecord,
  SchedulerState,
} from "../shared/types";

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; reason?: string };
  if (!res.ok) {
    throw new Error(data.error || data.reason || `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  getDashboard: () => requestJson<DashboardSummary>("/api/dashboard"),
  getSettings: () =>
    requestJson<{ settings: AutomationSettings; scheduler: SchedulerState; env: EnvStatus }>(
      "/api/settings",
    ),
  saveSettings: (settings: Partial<AutomationSettings>) =>
    requestJson<{ settings: AutomationSettings; scheduler: SchedulerState }>("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings),
    }),
  runNow: (platform: PlatformType = "FACEBOOK") =>
    requestJson<{
      started: boolean;
      platform?: PlatformType;
      run?: AutomationRunRecord;
      summary?: DashboardSummary;
    }>("/api/scheduler/run-now", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ platform }),
    }),
  syncViews: (platform: PlatformType = "FACEBOOK") =>
    requestJson<{
      started: boolean;
      platform?: PlatformType;
      run?: AutomationRunRecord;
      summary?: DashboardSummary;
    }>("/api/scheduler/sync-views", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ platform }),
    }),
  toggleScheduler: (enabled: boolean, platform: PlatformType = "FACEBOOK") =>
    requestJson<{ platform?: PlatformType; settings: AutomationSettings; scheduler: SchedulerState }>(
      "/api/scheduler/toggle",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, platform }),
      },
    ),
  resetDelta: () =>
    requestJson<{ clearedFingerprints: number }>("/api/scheduler/reset-delta", {
      method: "POST",
    }),
  rescanAll: (platform: PlatformType = "FACEBOOK") =>
    requestJson<{
      started: boolean;
      platform?: PlatformType;
      clearedFingerprints: number;
      runId?: string;
      summary?: DashboardSummary;
    }>("/api/scheduler/rescan-all", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ platform }),
    }),
  cleanDuplicates: () =>
    requestJson<{
      removedDuplicateReels: number;
      removedLinkedPlaceholders: number;
      removedReelTemplates: number;
      removedCommentDuplicates: number;
      reactivatedReels: number;
    }>("/api/maintenance/clean-duplicates", {
      method: "POST",
    }),
  reactivateReadyReels: () =>
    requestJson<{ reactivated: number; remainingPaused: number }>("/api/reels/reactivate-ready", {
      method: "POST",
    }),
  getReels: (search = "", status = "all") => {
    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (status && status !== "all") params.set("status", status);
    return requestJson<{ reels: ReelRecord[]; total: number }>(`/api/reels?${params.toString()}`);
  },
  createReel: (payload: Record<string, unknown>) =>
    requestJson<{ reel: ReelRecord }>("/api/reels", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  updateReel: (mediaId: string, payload: Record<string, unknown>) =>
    requestJson<{ reel: ReelRecord }>(`/api/reels/${encodeURIComponent(mediaId)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  deleteReel: (mediaId: string) =>
    requestJson<{ deleted: string; remaining: number }>(`/api/reels/${encodeURIComponent(mediaId)}`, {
      method: "DELETE",
    }),
  getComments: (
    search = "",
    verdict = "ALL",
    platform: "ALL" | PlatformType = "ALL",
    page = 1,
    pageSize = 25,
  ) => {
    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (verdict && verdict !== "ALL") params.set("verdict", verdict);
    if (platform && platform !== "ALL") params.set("platform", platform);
    params.set("page", String(page));
    params.set("pageSize", String(pageSize));
    return requestJson<{
      comments: ProcessedCommentRecord[];
      total: number;
      filteredTotal: number;
      page: number;
      pageSize: number;
      totalPages: number;
    }>(`/api/comments?${params.toString()}`);
  },
  updateCommentVerdict: (commentId: string, verdict: string) =>
    requestJson<{ comment: ProcessedCommentRecord }>(
      `/api/comments/${encodeURIComponent(commentId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ verdict }),
      },
    ),
  deleteComment: (commentId: string) =>
    requestJson<{ deleted: string; remaining: number }>(
      `/api/comments/${encodeURIComponent(commentId)}`,
      {
        method: "DELETE",
      },
    ),
  repairErrorComments: () =>
    requestJson<{
      checked: number;
      repaired: number;
      requeued: number;
      unresolved: number;
      usedLiveLookup: boolean;
      details: Array<{
        commentId: string;
        oldMediaId: string;
        newMediaId: string | null;
        status: string;
      }>;
    }>("/api/comments/repair-errors", {
      method: "POST",
    }),
  evaluateComment: (mediaId: string, message: string, useAi: boolean) =>
    requestJson<{
      reel: { mediaId: string; title: string; correctOption: string };
      deterministic: {
        verdict: "CORRECT" | "WRONG" | "IGNORE";
        normalized: string;
        detectedLetters: string[];
        matchedCorrectKeyword: boolean;
        matchedWrongKeyword: boolean;
        reason: string;
      };
      sheetFallback: string | null;
      aiDraft: { verdict: string; reply: string; modelUsed: string | null } | null;
      aiError: string | null;
    }>("/api/evaluate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mediaId, message, useAi }),
    }),
  getRuns: () => requestJson<{ runs: AutomationRunRecord[] }>("/api/runs"),
  importExcel: async (file: File, mode: "merge" | "replace") => {
    const form = new FormData();
    form.append("file", file);
    form.append("mode", mode);
    return requestJson<{
      mode: string;
      sheetsFound: string[];
      addedReels: number;
      updatedReels: number;
      addedComments: number;
      totalReels: number;
      totalComments: number;
    }>("/api/excel/import", {
      method: "POST",
      body: form,
    });
  },
  downloadExcel: async (endpoint: string, filename: string) => {
    const res = await fetch(endpoint, {
      method: "GET",
      credentials: "same-origin",
      headers: {
        Accept: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/octet-stream",
      },
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      let serverMessage = "";
      try {
        const parsed = JSON.parse(text) as { error?: string; reason?: string };
        serverMessage = parsed.error || parsed.reason || "";
      } catch {
        // Non-JSON error body
      }
      throw new Error(serverMessage || `Excel download failed (${res.status}).`);
    }
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const isZipXlsx =
      bytes.length >= 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      bytes[2] === 0x03 &&
      bytes[3] === 0x04;
    if (!isZipXlsx) {
      throw new Error("Server did not return a valid .xlsx workbook.");
    }
    const blob = new Blob([bytes], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    }
  },
};

export function formatNumber(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  return new Intl.NumberFormat("en-US").format(n);
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const totalSec = ms / 1000;
  if (totalSec < 60) return `${totalSec.toFixed(1)}s`;
  const min = Math.floor(totalSec / 60);
  const sec = Math.round(totalSec % 60);
  return `${min}m ${sec}s`;
}

export function formatCountdown(targetIso: string | null, nowMs: number): string {
  if (!targetIso) return "Paused";
  const targetMs = Date.parse(targetIso);
  if (!Number.isFinite(targetMs)) return "—";
  const diff = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  const hrs = Math.floor(diff / 3600);
  const mins = Math.floor((diff % 3600) / 60);
  const secs = diff % 60;
  const pad = (v: number) => String(v).padStart(2, "0");
  if (hrs > 0) return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}

export function formatTimestamp(iso: string | null): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function formatRelativeTime(iso: string | null, nowMs: number): string {
  if (!iso) return "Never";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  const diffSec = Math.round((nowMs - t) / 1000);
  if (diffSec < 60) return `${Math.max(0, diffSec)}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  return `${diffDay}d ago`;
}
