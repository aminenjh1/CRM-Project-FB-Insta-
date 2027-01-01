import { useState, useEffect, useCallback } from "react";
import { Search, Plus, Upload, Download, Trash2, Edit2, Sparkles, Play } from "lucide-react";
import type { ReelRecord } from "../shared/types";
import { isAutoSyncPlaceholder, isReelReadyToAnswer } from "../shared/quizEvaluator";
import { api, formatNumber } from "../utils/api";
import { ReelModal } from "./ReelModal";

interface ReelsViewProps {
  onOpenImport: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
  onDataChanged: () => void;
  refreshToken: number;
}

const FILTERS = [
  { key: "all", label: "All" },
  { key: "live", label: "Live" },
  { key: "active", label: "Active" },
  { key: "instagram", label: "IG Linked" },
  { key: "ig_unlinked", label: "IG Unlinked" },
  { key: "placeholder", label: "Auto-Sync" },
  { key: "inactive", label: "Paused" },
];

export function ReelsView({ onOpenImport, onNotify, onDataChanged, refreshToken }: ReelsViewProps) {
  const [reels, setReels] = useState<ReelRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [modalOpen, setModalOpen] = useState(false);
  const [editingReel, setEditingReel] = useState<ReelRecord | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [reactivating, setReactivating] = useState(false);
  const [exporting, setExporting] = useState(false);

  const fetchReels = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.getReels(search, statusFilter);
      setReels(data.reels);
      setTotal(data.total);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Failed to load Reels.", true);
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, onNotify]);

  useEffect(() => {
    void fetchReels();
  }, [fetchReels, refreshToken]);

  const handleToggleActive = async (reel: ReelRecord) => {
    try {
      await api.updateReel(reel.mediaId, { active: !reel.active });
      await fetchReels();
      onDataChanged();
      onNotify(`Reel ${reel.mediaId} marked ${!reel.active ? "active" : "paused"}.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Failed to update Reel.", true);
    }
  };

  const handleDelete = async (mediaId: string) => {
    try {
      await api.deleteReel(mediaId);
      setConfirmDeleteId(null);
      await fetchReels();
      onDataChanged();
      onNotify(`Deleted Reel ${mediaId}.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Failed to delete Reel.", true);
    }
  };

  const handleCleanDuplicates = async () => {
    setCleaning(true);
    try {
      const res = await api.cleanDuplicates();
      await fetchReels();
      onDataChanged();
      onNotify(
        `Cleaned ${res.removedDuplicateReels} duplicate Reel(s), ${res.removedLinkedPlaceholders} stale AUTO_SYNC, ${res.removedReelTemplates} extra template(s), ${res.removedCommentDuplicates} duplicate comment(s) · reactivated ${res.reactivatedReels} ready Reel(s).`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Cleanup failed.", true);
    } finally {
      setCleaning(false);
    }
  };

  const handleReactivateReady = async () => {
    setReactivating(true);
    try {
      const res = await api.reactivateReadyReels();
      await fetchReels();
      onDataChanged();
      onNotify(
        res.reactivated > 0
          ? `Reactivated ${res.reactivated} ready live Reel(s) (${res.remainingPaused} still paused).`
          : `No auto-reactivatable Reels found (${res.remainingPaused} paused manually or missing official answer).`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Failed to reactivate Reels.", true);
    } finally {
      setReactivating(false);
    }
  };

  const handleExportExcel = async () => {
    setExporting(true);
    try {
      await api.downloadExcel("/api/excel/export", "QuizLab_Defi_Export.xlsx");
      onNotify("Exported QuizLab_Defi_Export.xlsx.");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Failed to export Excel workbook.", true);
    } finally {
      setExporting(false);
    }
  };

  const readyPausedCount = reels.filter(
    (r) => !r.active && !r.manuallyPaused && isReelReadyToAnswer(r),
  ).length;

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <div className="flex flex-wrap items-center gap-2.5 lg:flex-nowrap min-w-0">
          <div className="relative w-full sm:w-56 shrink-0">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search FB/IG ID, title..."
              aria-label="Search Reels"
              className="w-full rounded-md border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
          </div>

          <div className="flex max-w-full items-center gap-0.5 overflow-x-auto rounded-md border border-slate-200 bg-slate-100 p-1 flex-nowrap shrink-0">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => setStatusFilter(f.key)}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  statusFilter === f.key
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {(statusFilter === "inactive" || readyPausedCount > 0) && (
            <button
              type="button"
              onClick={handleReactivateReady}
              disabled={reactivating}
              className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Play className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
              {reactivating ? "Reactivating..." : "Reactivate Ready"}
            </button>
          )}
          <button
            type="button"
            onClick={handleCleanDuplicates}
            disabled={cleaning}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Sparkles className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
            {cleaning ? "Cleaning..." : "Clean Duplicates"}
          </button>
          <button
            type="button"
            onClick={handleExportExcel}
            disabled={exporting}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
            {exporting ? "Exporting..." : "Export Excel"}
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingReel(null);
              setModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#1D4ED8] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-[#1E40AF] whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add Reel
          </button>
        </div>
      </div>

      {/* Data Table */}
      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3 text-xs text-slate-500">
          <span>
            Showing <strong className="font-mono font-medium text-slate-900 tabular-nums">{reels.length}</strong>{" "}
            of <strong className="font-mono font-medium text-slate-900 tabular-nums">{total}</strong>{" "}
            Reels (Feuille 1 catalog)
          </span>
          <span className="whitespace-nowrap shrink-0">Newest first</span>
        </div>

        {loading ? (
          <div className="space-y-3 p-6">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-10 animate-pulse rounded bg-slate-100" />
            ))}
          </div>
        ) : reels.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-medium text-slate-900">No Reels match your filter</p>
            <p className="mt-1 text-xs text-slate-500">
              Import your Excel workbook or add a new Reel to get started.
            </p>
            <button
              type="button"
              onClick={onOpenImport}
              className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-[#1D4ED8] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E40AF]"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              Import Excel Workbook
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <th className="px-4 py-2.5 whitespace-nowrap">Media IDs</th>
                  <th className="px-4 py-2.5">Quiz Question & Title</th>
                  <th className="px-4 py-2.5 text-center whitespace-nowrap">Answer</th>
                  <th className="px-4 py-2.5 text-right whitespace-nowrap">Templates</th>
                  <th className="px-4 py-2.5 text-right whitespace-nowrap">Views</th>
                  <th className="px-4 py-2.5 whitespace-nowrap">Status</th>
                  <th className="px-4 py-2.5 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {reels.map((reel, idx) => {
                  const isPlaceholder = isAutoSyncPlaceholder(reel.mediaId);
                  return (
                    <tr key={`${reel.mediaId}-${idx}`} className="transition-colors hover:bg-slate-50/70">
                      <td className="px-4 py-3 align-top">
                        <div className="font-mono text-xs text-slate-800 whitespace-nowrap">
                          {reel.mediaId}
                        </div>
                        {reel.igMediaId && (
                          <div className="mt-0.5 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                            IG: {reel.igMediaId}
                          </div>
                        )}
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {isPlaceholder ? "Scheduled (Auto-Sync)" : "Live post"}
                        </div>
                      </td>
                      <td className="max-w-md px-4 py-3 align-top">
                        <div className="line-clamp-2 text-xs leading-relaxed text-slate-900">
                          {reel.title}
                        </div>
                        {reel.correctKeywords.length > 0 && (
                          <div className="mt-1 truncate text-[11px] text-slate-500">
                            Keys: {reel.correctKeywords.slice(0, 5).join(", ")}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-center align-top">
                        <span className="font-mono text-sm font-semibold text-[#1D4ED8]">
                          {reel.correctOption}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right align-top font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {reel.correctReplies.length} / {reel.wrongReplies.length}
                      </td>
                      <td className="px-4 py-3 text-right align-top font-mono text-xs text-slate-900 tabular-nums whitespace-nowrap">
                        <div>{formatNumber(reel.views)}</div>
                        {reel.igViews !== undefined && reel.igViews !== null && (
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            IG {formatNumber(reel.igViews)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 align-top">
                        <button
                          type="button"
                          onClick={() => void handleToggleActive(reel)}
                          className={`text-xs font-medium underline-offset-2 hover:underline whitespace-nowrap ${
                            reel.active ? "text-emerald-700" : "text-slate-600"
                          }`}
                          aria-label={`Toggle active status for ${reel.mediaId}`}
                        >
                          {reel.active ? "Active" : "Paused"}
                        </button>
                        {!reel.active && reel.pauseReason && (
                          <div className="mt-0.5 max-w-[160px] text-[10px] leading-snug text-amber-700">
                            {reel.pauseReason}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right align-top whitespace-nowrap">
                        {confirmDeleteId === reel.mediaId ? (
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleDelete(reel.mediaId)}
                              className="text-xs font-semibold text-red-700 hover:underline"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="text-xs text-slate-500 hover:text-slate-800"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingReel(reel);
                                setModalOpen(true);
                              }}
                              className="rounded p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
                              aria-label={`Edit ${reel.mediaId}`}
                            >
                              <Edit2 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(reel.mediaId)}
                              className="rounded p-1.5 text-slate-500 transition-colors hover:bg-red-50 hover:text-red-700"
                              aria-label={`Delete ${reel.mediaId}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ReelModal
        open={modalOpen}
        editingReel={editingReel}
        onClose={() => setModalOpen(false)}
        onSaved={(msg) => {
          onNotify(msg);
          void fetchReels();
          onDataChanged();
        }}
      />
    </div>
  );
}
