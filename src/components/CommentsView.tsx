import { useState, useEffect, useCallback, useMemo, type FormEvent } from "react";
import {
  Search,
  FlaskConical,
  RotateCcw,
  Ban,
  Wrench,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Trash2,
} from "lucide-react";
import type { PlatformType, ProcessedCommentRecord, ReelRecord } from "../shared/types";
import { isAutoSyncPlaceholder } from "../shared/quizEvaluator";
import { api, formatNumber, formatTimestamp } from "../utils/api";

interface CommentsViewProps {
  onNotify: (msg: string, isError?: boolean) => void;
  onDataChanged: () => void;
  refreshToken: number;
}

const VERDICT_FILTERS = [
  { key: "ALL", label: "All" },
  { key: "PENDING", label: "Pending" },
  { key: "CORRECT", label: "Correct" },
  { key: "WRONG", label: "Wrong" },
  { key: "IGNORED", label: "Ignored" },
  { key: "REPLY_ERROR", label: "Errors" },
];

const PLATFORM_FILTERS: Array<{ key: "ALL" | PlatformType; label: string }> = [
  { key: "ALL", label: "All Platforms" },
  { key: "FACEBOOK", label: "Facebook" },
  { key: "INSTAGRAM", label: "Instagram" },
];

const PAGE_SIZE_OPTIONS = [25, 50, 100];

function verdictTone(verdict: string): string {
  const v = verdict.toUpperCase();
  if (v.startsWith("CORRECT")) return "text-emerald-700 font-medium";
  if (v.startsWith("WRONG")) return "text-amber-700 font-medium";
  if (v === "PENDING") return "text-[#1D4ED8] font-medium";
  if (v === "REPLY_ERROR") return "text-red-700 font-medium";
  return "text-slate-500";
}

function getVisiblePageNumbers(currentPage: number, totalPages: number): Array<number | "ellipsis"> {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages: Array<number | "ellipsis"> = [1];
  const windowStart = Math.max(2, currentPage - 1);
  const windowEnd = Math.min(totalPages - 1, currentPage + 1);

  if (windowStart > 2) pages.push("ellipsis");
  for (let p = windowStart; p <= windowEnd; p++) pages.push(p);
  if (windowEnd < totalPages - 1) pages.push("ellipsis");
  pages.push(totalPages);
  return pages;
}

export function CommentsView({ onNotify, onDataChanged, refreshToken }: CommentsViewProps) {
  const [comments, setComments] = useState<ProcessedCommentRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [filteredTotal, setFilteredTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [totalPages, setTotalPages] = useState(1);
  const [reels, setReels] = useState<ReelRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [verdictFilter, setVerdictFilter] = useState("ALL");
  const [platformFilter, setPlatformFilter] = useState<"ALL" | PlatformType>("ALL");

  // Evaluator tester state
  const [testerOpen, setTesterOpen] = useState(false);
  const [testMediaId, setTestMediaId] = useState("");
  const [testMessage, setTestMessage] = useState("");
  const [testUseAi, setTestUseAi] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [evalResult, setEvalResult] = useState<{
    reel: { mediaId: string; title: string; correctOption: string };
    deterministic: {
      verdict: "CORRECT" | "WRONG" | "IGNORE";
      normalized: string;
      detectedLetters: string[];
      reason: string;
    };
    sheetFallback: string | null;
    aiDraft: { verdict: string; reply: string; modelUsed: string | null } | null;
    aiError: string | null;
  } | null>(null);

  const loadComments = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.getComments(search, verdictFilter, platformFilter, page, pageSize);
      setComments(data.comments);
      setTotal(data.total);
      setFilteredTotal(data.filteredTotal ?? data.total);
      setTotalPages(data.totalPages || 1);
      if (data.page && data.page !== page) {
        setPage(data.page);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Failed to load comments.", true);
    } finally {
      setLoading(false);
    }
  }, [search, verdictFilter, platformFilter, page, pageSize, onNotify]);

  useEffect(() => {
    void loadComments();
  }, [loadComments, refreshToken]);

  useEffect(() => {
    api
      .getReels("", "all")
      .then((res) => {
        setReels(res.reels);
        if (!testMediaId && res.reels.length > 0) {
          setTestMediaId(res.reels[0].mediaId);
        }
      })
      .catch(() => {});
  }, [refreshToken, testMediaId]);

  const handleSetVerdict = async (commentId: string, verdict: string) => {
    try {
      await api.updateCommentVerdict(commentId, verdict);
      await loadComments();
      onDataChanged();
      onNotify(`Comment ${commentId} updated to ${verdict}.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Update failed.", true);
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    setDeletingId(commentId);
    try {
      await api.deleteComment(commentId);
      await loadComments();
      onDataChanged();
      onNotify(`Comment ${commentId} deleted from log.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Delete failed.", true);
    } finally {
      setDeletingId(null);
    }
  };

  const { liveFbIdSet, liveIgIdSet } = useMemo(() => {
    const fb = new Set<string>();
    const ig = new Set<string>();
    for (const r of reels) {
      if (!isAutoSyncPlaceholder(r.mediaId)) {
        fb.add(r.mediaId.trim());
      }
      if (r.igMediaId && r.igMediaId.trim()) {
        ig.add(r.igMediaId.trim());
      }
    }
    return { liveFbIdSet: fb, liveIgIdSet: ig };
  }, [reels]);

  const handleRepairErrors = async () => {
    setRepairing(true);
    try {
      const res = await api.repairErrorComments();
      await loadComments();
      onDataChanged();
      if (res.checked === 0) {
        onNotify("All comments already match valid live Reel IDs.");
      } else {
        const mode = res.usedLiveLookup ? "Meta lookup + catalog match" : "catalog match only (connect token for live lookup)";
        onNotify(
          `Checked ${res.checked} row(s): repaired ${res.repaired}, re-queued ${res.requeued}, ${res.unresolved} unresolved (${mode}).`,
          res.repaired === 0 && res.unresolved > 0,
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Repair failed.", true);
    } finally {
      setRepairing(false);
    }
  };

  const handleEvaluate = async (e: FormEvent) => {
    e.preventDefault();
    if (!testMediaId || !testMessage.trim()) {
      onNotify("Select a Reel and enter a sample comment.", true);
      return;
    }
    setEvaluating(true);
    try {
      const res = await api.evaluateComment(testMediaId, testMessage.trim(), testUseAi);
      setEvalResult(res);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Evaluation failed.", true);
    } finally {
      setEvaluating(false);
    }
  };

  const startRow = comments.length > 0 ? (page - 1) * pageSize + 1 : 0;
  const endRow = comments.length > 0 ? startRow + comments.length - 1 : 0;
  const isFiltered = Boolean(search.trim()) || verdictFilter !== "ALL" || platformFilter !== "ALL";
  const pageNumbers = getVisiblePageNumbers(page, totalPages);

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative w-full sm:w-64">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search user, comment, or ID..."
              aria-label="Search comments"
              className="w-full rounded-md border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
          </div>

          <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-md border border-slate-200 bg-slate-100 p-1 flex-nowrap">
            {PLATFORM_FILTERS.map((pf) => (
              <button
                key={pf.key}
                type="button"
                onClick={() => {
                  setPlatformFilter(pf.key);
                  setPage(1);
                }}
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

          <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-md border border-slate-200 bg-slate-100 p-1 flex-nowrap">
            {VERDICT_FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => {
                  setVerdictFilter(f.key);
                  setPage(1);
                }}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  verdictFilter === f.key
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
          <button
            type="button"
            onClick={() => void handleRepairErrors()}
            disabled={repairing}
            className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            title="Check REPLY_ERROR and unmatched comments against Meta & the Reel catalog, repair truncated/missing-prefix Media IDs, and re-queue them as PENDING"
          >
            <Wrench className={`h-3.5 w-3.5 ${repairing ? "animate-pulse" : ""}`} aria-hidden="true" />
            {repairing ? "Checking..." : "Repair Error IDs"}
          </button>

          <button
            type="button"
            onClick={() => setTesterOpen((prev) => !prev)}
            className={`inline-flex items-center gap-2 rounded-md border px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              testerOpen
                ? "border-[#1D4ED8] bg-blue-50 text-[#1D4ED8]"
                : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
            {testerOpen ? "Hide Evaluator" : "Test Evaluator"}
          </button>
        </div>
      </div>

      {/* Interactive Comment Evaluator Drawer */}
      {testerOpen && (
        <section className="rounded-lg border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">Comment Evaluator Tester</h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Test the ported fuzzy French keyword matcher and option letter parser before replies go
            live.
          </p>

          <form onSubmit={handleEvaluate} className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <label htmlFor="eval-reel-select" className="block text-xs font-medium text-slate-700">
                Target Reel
              </label>
              <select
                id="eval-reel-select"
                value={testMediaId}
                onChange={(e) => setTestMediaId(e.target.value)}
                className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
              >
                {reels.map((r) => (
                  <option key={r.mediaId} value={r.mediaId}>
                    [{r.correctOption}] {r.title.slice(0, 72)}
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-5">
              <label htmlFor="eval-message-input" className="block text-xs font-medium text-slate-700">
                Sample Follower Comment
              </label>
              <input
                id="eval-message-input"
                type="text"
                value={testMessage}
                onChange={(e) => setTestMessage(e.target.value)}
                placeholder="e.g. Je pense que c'est la b"
                className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
              />
            </div>

            <div className="flex items-end gap-2 lg:col-span-2">
              <button
                type="submit"
                disabled={evaluating}
                className="w-full rounded-md bg-[#1D4ED8] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#1E40AF] disabled:opacity-50"
              >
                {evaluating ? "Testing..." : "Evaluate"}
              </button>
            </div>

            <div className="lg:col-span-12">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-600">
                <input
                  type="checkbox"
                  checked={testUseAi}
                  onChange={(e) => setTestUseAi(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 accent-[#1D4ED8]"
                />
                Also draft a French reply using Gemini (requires GEMINI_API_KEY on server)
              </label>
            </div>
          </form>

          {evalResult && (
            <div className="mt-4 border-t border-slate-200 pt-4 text-xs">
              <div className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-slate-500">Deterministic verdict:</span>
                  <span className={verdictTone(evalResult.deterministic.verdict)} data-testid="eval-verdict">
                    {evalResult.deterministic.verdict}
                  </span>
                </div>
                <span className="hidden sm:inline" aria-hidden="true">·</span>
                <span className="text-slate-600">{evalResult.deterministic.reason}</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-slate-500">
                <span>
                  Normalized: <span className="font-mono text-slate-800">{evalResult.deterministic.normalized || "—"}</span>
                </span>
                <span>
                  Detected letters:{" "}
                  <span className="font-mono text-slate-800">
                    {evalResult.deterministic.detectedLetters.length > 0
                      ? evalResult.deterministic.detectedLetters.join(", ")
                      : "None"}
                  </span>
                </span>
              </div>
              {evalResult.sheetFallback && (
                <p className="mt-2 text-slate-700">
                  <strong className="font-medium text-slate-900">Sheet fallback reply:</strong>{" "}
                  {evalResult.sheetFallback}
                </p>
              )}
              {evalResult.aiDraft && (
                <p className="mt-2 text-slate-700">
                  <strong className="font-medium text-slate-900">
                    Gemini draft ({evalResult.aiDraft.modelUsed || "model"}):
                  </strong>{" "}
                  {evalResult.aiDraft.reply}
                </p>
              )}
              {evalResult.aiError && <p className="mt-2 text-amber-700">{evalResult.aiError}</p>}
            </div>
          )}
        </section>
      )}

      {/* Table */}
      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3 text-xs text-slate-500">
          <span data-testid="comments-range-summary">
            {filteredTotal === 0 ? (
              <>
                Showing <strong className="font-mono font-medium text-slate-900 tabular-nums">0</strong>{" "}
                comments
              </>
            ) : (
              <>
                Showing{" "}
                <strong className="font-mono font-medium text-slate-900 tabular-nums">
                  {formatNumber(startRow)}–{formatNumber(endRow)}
                </strong>{" "}
                of{" "}
                <strong className="font-mono font-medium text-slate-900 tabular-nums">
                  {formatNumber(filteredTotal)}
                </strong>{" "}
                {isFiltered ? `matching (${formatNumber(total)} total)` : "comments"}
              </>
            )}
          </span>
          <div className="flex items-center gap-3">
            <label htmlFor="comments-page-size" className="text-xs text-slate-500 whitespace-nowrap">
              Rows per page
            </label>
            <select
              id="comments-page-size"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs text-slate-700 tabular-nums focus:border-[#1D4ED8] focus:outline-none"
            >
              {PAGE_SIZE_OPTIONS.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
            <span className="hidden sm:inline whitespace-nowrap shrink-0">Newest first</span>
          </div>
        </div>

        {loading ? (
          <div className="space-y-3 p-6">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-10 animate-pulse rounded bg-slate-100" />
            ))}
          </div>
        ) : comments.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-slate-500">
            No comments match your current search, platform, or verdict filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <th className="px-4 py-2.5 whitespace-nowrap">Follower</th>
                  <th className="px-4 py-2.5">Comment & Reply</th>
                  <th className="px-4 py-2.5 whitespace-nowrap">Media ID</th>
                  <th className="px-4 py-2.5 whitespace-nowrap">Verdict</th>
                  <th className="px-4 py-2.5 whitespace-nowrap">Timestamp</th>
                  <th className="px-4 py-2.5 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {comments.map((c) => {
                  const isIg = (c.platform || "FACEBOOK") === "INSTAGRAM";
                  const knownMedia = isIg
                    ? liveIgIdSet.has(c.mediaId.trim())
                    : liveFbIdSet.has(c.mediaId.trim());
                  const hasCatalog = isIg ? liveIgIdSet.size > 0 : liveFbIdSet.size > 0;
                  return (
                    <tr key={c.commentId} className="transition-colors hover:bg-slate-50/70">
                      <td className="px-4 py-3 align-top whitespace-nowrap">
                        <div className="text-xs font-medium text-slate-900">{c.userName}</div>
                        <div className="font-mono text-[11px] text-slate-400">
                          {isIg ? "Instagram" : "Facebook"} · {c.commentId}
                        </div>
                      </td>
                      <td className="max-w-md px-4 py-3 align-top">
                        <div className="text-xs text-slate-900">{c.userComment}</div>
                        {c.replyText && (
                          <div className="mt-1 text-[11px] text-slate-500">
                            Reply: {c.replyText}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 align-top whitespace-nowrap">
                        <div className="font-mono text-[11px] text-slate-600">{c.mediaId}</div>
                        {hasCatalog && !knownMedia && (
                          <div className="mt-0.5 text-[11px] font-medium text-red-600">
                            Not in {isIg ? "Instagram" : "live"} catalog
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 align-top whitespace-nowrap">
                        <span className={`text-xs ${verdictTone(c.verdict)}`}>{c.verdict}</span>
                      </td>
                      <td className="px-4 py-3 align-top font-mono text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                        {formatTimestamp(c.timestamp)}
                      </td>
                      <td className="px-4 py-3 text-right align-top whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {c.verdict !== "PENDING" && (
                            <button
                              type="button"
                              onClick={() => void handleSetVerdict(c.commentId, "PENDING")}
                              className="rounded p-1.5 text-slate-500 transition-colors hover:bg-blue-50 hover:text-[#1D4ED8]"
                              aria-label={`Re-queue ${c.commentId}`}
                              title="Re-queue as PENDING"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {c.verdict !== "IGNORED" && (
                            <button
                              type="button"
                              onClick={() => void handleSetVerdict(c.commentId, "IGNORED")}
                              className="rounded p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
                              aria-label={`Ignore ${c.commentId}`}
                              title="Mark as IGNORED"
                            >
                              <Ban className="h-3.5 w-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleDeleteComment(c.commentId)}
                            disabled={deletingId === c.commentId}
                            className="rounded p-1.5 text-slate-500 transition-colors hover:bg-red-50 hover:text-red-600 disabled:opacity-40"
                            aria-label={`Delete comment ${c.commentId}`}
                            title="Delete comment"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Footer */}
        <nav
          aria-label="Comments pagination"
          className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/70 px-5 py-3 text-xs text-slate-600"
        >
          <span className="font-mono tabular-nums" data-testid="comments-page-indicator">
            Page <strong className="font-semibold text-slate-900">{page}</strong> of{" "}
            <strong className="font-semibold text-slate-900">{totalPages}</strong>
          </span>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => setPage(1)}
              disabled={loading || page <= 1}
              aria-label="First page"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronsLeft className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={loading || page <= 1}
              aria-label="Previous page"
              className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Prev
            </button>

            <div className="hidden items-center gap-1 sm:flex">
              {pageNumbers.map((item, idx) =>
                item === "ellipsis" ? (
                  <span
                    key={`ellipsis-${idx}`}
                    className="px-1.5 font-mono text-slate-400 select-none"
                    aria-hidden="true"
                  >
                    …
                  </span>
                ) : (
                  <button
                    key={item}
                    type="button"
                    onClick={() => setPage(item)}
                    disabled={loading}
                    aria-label={`Page ${item}`}
                    aria-current={item === page ? "page" : undefined}
                    className={`inline-flex h-8 min-w-8 items-center justify-center rounded-md border px-2 font-mono text-xs tabular-nums transition-colors ${
                      item === page
                        ? "border-[#1D4ED8] bg-[#1D4ED8] font-semibold text-white"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {item}
                  </button>
                ),
              )}
            </div>

            <button
              type="button"
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={loading || page >= totalPages}
              aria-label="Next page"
              className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setPage(totalPages)}
              disabled={loading || page >= totalPages}
              aria-label="Last page"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronsRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </nav>
      </div>
    </div>
  );
}
