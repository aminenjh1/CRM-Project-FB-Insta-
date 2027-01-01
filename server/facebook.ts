import {
  classifyMultiProbeError,
  extractInsightMetricValue,
  isAutoSyncPlaceholder,
  shouldContinueCommentPagination,
  type StreamProbeEntryInput,
} from "../src/shared/quizEvaluator";

export interface FbConfig {
  pageId: string;
  pageAccessToken: string;
  graphApiVersion: string;
  requestDelayMs: number;
}

export interface FbPost {
  id: string;
  message?: string;
  story?: string;
  created_time?: string;
  attachments?: {
    data?: Array<{
      description?: string;
      title?: string;
    }>;
  };
}

export interface FbComment {
  id: string;
  message?: string;
  created_time?: string;
  from?: { id?: string; name?: string };
  parent?: { id?: string };
  comments?: { data?: Array<{ id?: string; from?: { id?: string } }> };
}

export interface DeltaProbeInfo {
  totalCount: number;
  latestCommentId: string;
  latestCommentIds: string[];
  streamTotalCount?: number;
  streamLatestCommentId?: string;
  streamLatestCommentIds?: string[];
  streamLatestCommentEntries?: StreamProbeEntryInput[];
}

export interface FbContext {
  config: FbConfig;
  throttled: boolean;
  onLog: (level: "info" | "warn" | "error", msg: string) => void;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getEnvFacebookConfig(graphApiVersionFallback = "v27.0"): {
  pageId: string;
  pageAccessToken: string;
  graphApiVersion: string;
  isConfigured: boolean;
} {
  const pageId = (process.env.FB_PAGE_ID || "").trim();
  const pageAccessToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
  const graphApiVersion = (process.env.FB_GRAPH_API_VERSION || graphApiVersionFallback || "v27.0").trim();
  return {
    pageId,
    pageAccessToken,
    graphApiVersion,
    isConfigured: Boolean(pageId && pageAccessToken),
  };
}

function isMetaTransientError(httpCode: number, bodyText: string): boolean {
  if (httpCode === 429 || httpCode >= 500) return true;
  if (!bodyText) return false;
  try {
    const parsed = JSON.parse(bodyText) as { error?: { code?: number } };
    const errCode = Number(parsed?.error?.code);
    return [1, 2, 4, 17, 32, 341, 613].includes(errCode);
  } catch {
    return false;
  }
}

async function safeGraphFetch(
  ctx: FbContext,
  url: string,
  init: RequestInit,
  label: string,
): Promise<{ status: number; text: string } | null> {
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await fetch(url, init);
      const text = await res.text();
      if (res.status === 429 || res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504) {
        const backoffMs = 2000 * Math.pow(2, attempt);
        ctx.onLog("warn", `[${label}] Transient HTTP ${res.status} (attempt ${attempt + 1}/${maxAttempts}). Backing off ${backoffMs}ms.`);
        await sleep(backoffMs);
        continue;
      }
      if (isMetaTransientError(res.status, text) && attempt < maxAttempts - 1) {
        const backoffMs = 2000 * Math.pow(2, attempt);
        ctx.onLog("warn", `[${label}] Meta rate-limit response (attempt ${attempt + 1}/${maxAttempts}). Backing off ${backoffMs}ms.`);
        await sleep(backoffMs);
        continue;
      }
      return { status: res.status, text };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isTraffic = /rate limit|too many requests|econnreset|etimedout/i.test(msg);
      const backoffMs = 2000 * Math.pow(2, attempt);
      ctx.onLog("warn", `[${label}] Network error (attempt ${attempt + 1}/${maxAttempts}): ${msg}`);
      if (attempt < maxAttempts - 1) {
        await sleep(backoffMs);
      } else if (isTraffic) {
        ctx.throttled = true;
      }
    }
  }
  return null;
}

function buildGraphRootUrl(version: string): string {
  const clean = /^v\d+\.\d+$/.test(version) ? version : "v27.0";
  return `https://graph.facebook.com/${clean}/`;
}

export async function fetchAllPagePosts(ctx: FbContext, maxPosts = 50): Promise<FbPost[]> {
  const limit = Math.min(Math.max(1, maxPosts), 50);
  const root = buildGraphRootUrl(ctx.config.graphApiVersion);
  const pageEnc = encodeURIComponent(ctx.config.pageId);
  const tokenEnc = encodeURIComponent(ctx.config.pageAccessToken);

  const primaryFields = "id,message,story,created_time,attachments{description,title}";
  const primaryUrl = `${root}${pageEnc}/published_posts?limit=${limit}&fields=${encodeURIComponent(primaryFields)}&access_token=${tokenEnc}`;
  let res = await safeGraphFetch(ctx, primaryUrl, { method: "GET" }, "fetchAllPagePosts");

  if (!res || res.status !== 200) {
    const fallbackFields = "id,message,story,created_time";
    const fallbackUrl = `${root}${pageEnc}/published_posts?limit=${limit}&fields=${encodeURIComponent(fallbackFields)}&access_token=${tokenEnc}`;
    res = await safeGraphFetch(ctx, fallbackUrl, { method: "GET" }, "fetchAllPagePosts:fallback");
  }

  if (!res || res.status !== 200) return [];
  try {
    const json = JSON.parse(res.text) as { data?: FbPost[] };
    return Array.isArray(json.data) ? json.data : [];
  } catch {
    return [];
  }
}

export async function probeReelsDeltaBatch(
  ctx: FbContext,
  mediaIds: string[],
): Promise<{ results: Record<string, DeltaProbeInfo>; missingObjectIds: string[] }> {
  const results: Record<string, DeltaProbeInfo> = {};
  const missingObjectIds: string[] = [];
  if (mediaIds.length === 0) return { results, missingObjectIds };

  const url = buildGraphRootUrl(ctx.config.graphApiVersion);
  // Meta Graph API v27.0 requires `.as(alias)` rather than `alias:field` inside multi-ID `fields=`.
  // Include `parent{id},from{id}` on stream_comments so sub-comment replies don't masquerade as unseen top-level comments.
  const dualMultiFields =
    "comments.filter(toplevel).order(reverse_chronological).limit(10).summary(true){id}," +
    "comments.as(stream_comments).filter(stream).order(reverse_chronological).limit(10).summary(true){id,parent{id},from{id}}";
  const topOnlyMultiFields =
    "comments.filter(toplevel).order(reverse_chronological).limit(10).summary(true){id}";

  const parseStreamEntries = (
    rawData?: Array<{ id?: string; parent?: { id?: string }; from?: { id?: string } }>,
  ): StreamProbeEntryInput[] | undefined => {
    if (!Array.isArray(rawData)) return undefined;
    return rawData
      .map((d) => {
        const id = String(d?.id || "").trim();
        if (!id) return null;
        const fromId = d?.from?.id ? String(d.from.id).trim() : undefined;
        return {
          id,
          isSub: Boolean(d?.parent?.id),
          ...(fromId ? { fromId } : {}),
        };
      })
      .filter((x): x is StreamProbeEntryInput => x !== null);
  };

  const parseMultiResponse = (text: string): boolean => {
    try {
      const json = JSON.parse(text) as Record<
        string,
        {
          comments?: { summary?: { total_count?: number }; data?: Array<{ id?: string }> };
          stream_comments?: {
            summary?: { total_count?: number };
            data?: Array<{ id?: string; parent?: { id?: string }; from?: { id?: string } }>;
          };
        }
      >;
      for (const mediaId of mediaIds) {
        const node = json[mediaId];
        if (!node) continue;
        const cObj = node.comments || {};
        const totalCount =
          cObj.summary && typeof cObj.summary.total_count === "number"
            ? cObj.summary.total_count
            : 0;
        const latestCommentIds = Array.isArray(cObj.data)
          ? cObj.data.map((d) => String(d?.id || "").trim()).filter(Boolean)
          : [];
        const latestCommentId = latestCommentIds[0] || "";

        const sObj = node.stream_comments;
        const streamTotalCount =
          sObj?.summary && typeof sObj.summary.total_count === "number"
            ? sObj.summary.total_count
            : undefined;
        const streamLatestCommentEntries = sObj ? parseStreamEntries(sObj.data) : undefined;
        const streamLatestCommentIds = streamLatestCommentEntries
          ? streamLatestCommentEntries.map((e) => e.id)
          : undefined;
        const streamLatestCommentId = streamLatestCommentIds ? streamLatestCommentIds[0] || "" : undefined;

        results[mediaId] = {
          totalCount,
          latestCommentId,
          latestCommentIds,
          ...(streamTotalCount !== undefined ? { streamTotalCount } : {}),
          ...(streamLatestCommentId !== undefined ? { streamLatestCommentId } : {}),
          ...(streamLatestCommentIds !== undefined ? { streamLatestCommentIds } : {}),
          ...(streamLatestCommentEntries !== undefined ? { streamLatestCommentEntries } : {}),
        };
      }
      return true;
    } catch (err) {
      ctx.onLog("warn", `DeltaProbe multi-ID parse warning: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  };

  let res = await safeGraphFetch(
    ctx,
    url,
    {
      method: "POST",
      body: new URLSearchParams({
        method: "get",
        ids: mediaIds.join(","),
        fields: dualMultiFields,
        access_token: ctx.config.pageAccessToken,
      }),
    },
    `DeltaProbe:dual:${mediaIds.length}`,
  );

  if (res && res.status === 200 && parseMultiResponse(res.text)) {
    return { results, missingObjectIds };
  }

  const errKind = res ? classifyMultiProbeError(res.status, res.text) : "OTHER";

  // Only retry un-aliased toplevel multi-ID if Meta actually rejected the `.as()` alias syntax.
  if (res && res.status === 400 && errKind === "ALIAS_SYNTAX_ERROR" && !ctx.throttled) {
    ctx.onLog(
      "warn",
      `DeltaProbe dual-alias unsupported on ${ctx.config.graphApiVersion}. Retrying toplevel-only multi-ID probe.`,
    );
    const topRes = await safeGraphFetch(
      ctx,
      url,
      {
        method: "POST",
        body: new URLSearchParams({
          method: "get",
          ids: mediaIds.join(","),
          fields: topOnlyMultiFields,
          access_token: ctx.config.pageAccessToken,
        }),
      },
      `DeltaProbe:${mediaIds.length}`,
    );
    if (topRes && topRes.status === 200 && parseMultiResponse(topRes.text)) {
      return { results, missingObjectIds };
    }
    res = topRes;
  }

  if (res) {
    ctx.onLog(
      "warn",
      errKind === "OBJECT_MISSING"
        ? `DeltaProbe chunk contains unavailable/deleted Media ID(s) — isolating individual Reels via batch fallback.`
        : `DeltaProbe multi-ID HTTP ${res.status}. Retrying chunk with isolated dual batch.`,
    );
  }

  if (ctx.throttled) return { results, missingObjectIds };

  // Isolated Batch POST fallback: probe BOTH toplevel & stream (limit=5) in chunks of 25 Reels (50 sub-requests max)
  const FALLBACK_CHUNK = 25;
  for (let start = 0; start < mediaIds.length; start += FALLBACK_CHUNK) {
    if (ctx.throttled) break;
    const subChunk = mediaIds.slice(start, start + FALLBACK_CHUNK);
    const batchRequests: Array<{ method: string; relative_url: string }> = [];
    for (const id of subChunk) {
      batchRequests.push({
        method: "GET",
        relative_url: `${id}/comments?filter=toplevel&order=reverse_chronological&limit=10&summary=true&fields=id`,
      });
      batchRequests.push({
        method: "GET",
        relative_url: `${id}/comments?filter=stream&order=reverse_chronological&limit=10&summary=true&fields=${encodeURIComponent("id,parent{id},from{id}")}`,
      });
    }

    const fallbackBody = new URLSearchParams({
      access_token: ctx.config.pageAccessToken,
      include_headers: "false",
      batch: JSON.stringify(batchRequests),
    });

    const fallbackRes = await safeGraphFetch(
      ctx,
      url,
      { method: "POST", body: fallbackBody },
      `DeltaProbeFallback:${subChunk.length}`,
    );
    if (!fallbackRes || fallbackRes.status !== 200) continue;

    try {
      const batchResponses = JSON.parse(fallbackRes.text) as Array<{ code?: number; body?: string }>;
      for (let i = 0; i < subChunk.length; i++) {
        const topItem = batchResponses[i * 2];
        const streamItem = batchResponses[i * 2 + 1];
        if (!topItem || topItem.code !== 200 || !topItem.body) {
          if (
            topItem &&
            (topItem.code === 400 || topItem.code === 404) &&
            classifyMultiProbeError(topItem.code, topItem.body || "") === "OBJECT_MISSING"
          ) {
            missingObjectIds.push(subChunk[i]);
          }
          continue;
        }
        try {
          const topJson = JSON.parse(topItem.body) as {
            summary?: { total_count?: number };
            data?: Array<{ id?: string }>;
          };
          const totalCount =
            topJson.summary && typeof topJson.summary.total_count === "number"
              ? topJson.summary.total_count
              : 0;
          const latestCommentIds = Array.isArray(topJson.data)
            ? topJson.data.map((d) => String(d?.id || "").trim()).filter(Boolean)
            : [];

          let streamTotalCount: number | undefined;
          let streamLatestCommentEntries: StreamProbeEntryInput[] | undefined;
          let streamLatestCommentIds: string[] | undefined;
          if (streamItem && streamItem.code === 200 && streamItem.body) {
            try {
              const sJson = JSON.parse(streamItem.body) as {
                summary?: { total_count?: number };
                data?: Array<{ id?: string; parent?: { id?: string }; from?: { id?: string } }>;
              };
              streamTotalCount =
                sJson.summary && typeof sJson.summary.total_count === "number"
                  ? sJson.summary.total_count
                  : undefined;
              streamLatestCommentEntries = parseStreamEntries(sJson.data) || [];
              streamLatestCommentIds = streamLatestCommentEntries.map((e) => e.id);
            } catch {
              // ignore stream sub-parse failure
            }
          }

          results[subChunk[i]] = {
            totalCount,
            latestCommentId: latestCommentIds[0] || "",
            latestCommentIds,
            ...(streamTotalCount !== undefined ? { streamTotalCount } : {}),
            ...(streamLatestCommentIds !== undefined
              ? {
                  streamLatestCommentId: streamLatestCommentIds[0] || "",
                  streamLatestCommentIds,
                  streamLatestCommentEntries,
                }
              : {}),
          };
        } catch {
          // Ignore individual malformed sub-response
        }
      }
    } catch (err) {
      ctx.onLog("warn", `DeltaProbe fallback parse error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { results, missingObjectIds };
}

function hasQuizLabReplied(comment: FbComment, pageId: string): boolean {
  if (!comment.comments?.data || !Array.isArray(comment.comments.data)) return false;
  return comment.comments.data.some((r) => r.from && String(r.from.id) === String(pageId));
}

export async function fetchNewTopLevelCommentsBatch(
  ctx: FbContext,
  mediaIds: string[],
  processedIds: Set<string>,
  dualFilter: boolean,
  options?: {
    forceDeepScan?: boolean;
    loggedCountByMedia?: Map<string, number>;
  },
): Promise<{
  byMedia: Record<string, FbComment[]>;
  autoLogged: Array<{
    commentId: string;
    mediaId: string;
    userName: string;
    userComment: string;
    verdict: string;
    created_time?: string;
  }>;
  succeededMediaIds: Set<string>;
  failedMediaIds: Set<string>;
}> {
  const byMedia: Record<string, FbComment[]> = {};
  const autoLogged: Array<{
    commentId: string;
    mediaId: string;
    userName: string;
    userComment: string;
    verdict: string;
    created_time?: string;
  }> = [];
  const rawByIdByMedia: Record<string, Record<string, FbComment>> = {};
  const failedMediaIds = new Set<string>();
  const topSucceeded = new Set<string>();
  const streamSucceeded = new Set<string>();
  const succeededMediaIds = new Set<string>();
  const topSummaryByMedia = new Map<string, number>();
  const topFetchedCountByMedia = new Map<string, number>();
  if (mediaIds.length === 0) return { byMedia, autoLogged, succeededMediaIds, failedMediaIds };

  const forceDeepScan = Boolean(options?.forceDeepScan);
  const loggedCountByMedia = options?.loggedCountByMedia;

  const fields = "id,message,created_time,from,parent{id},comments.limit(50){from,id}";
  const filterModes: Array<"toplevel" | "stream"> = dualFilter ? ["toplevel", "stream"] : ["toplevel"];
  const url = buildGraphRootUrl(ctx.config.graphApiVersion);

  for (const filterMode of filterModes) {
    if (ctx.throttled) {
      for (const id of mediaIds) failedMediaIds.add(id.trim());
      break;
    }

    let pendingPages = mediaIds.map((id) => ({ mediaId: id.trim(), after: null as string | null }));
    let pageRound = 0;

    while (pendingPages.length > 0 && pageRound < 12) {
      if (ctx.throttled) break;
      pageRound++;

      const batchRequests = pendingPages.map((item) => {
        const includeSummary = filterMode === "toplevel" && pageRound === 1 ? "&summary=true" : "";
        let relUrl = `${item.mediaId}/comments?filter=${filterMode}&order=reverse_chronological&limit=100${includeSummary}&fields=${fields}`;
        if (item.after) relUrl += `&after=${encodeURIComponent(item.after)}`;
        return { method: "GET", relative_url: relUrl };
      });

      const res = await safeGraphFetch(
        ctx,
        url,
        {
          method: "POST",
          body: new URLSearchParams({
            access_token: ctx.config.pageAccessToken,
            include_headers: "false",
            batch: JSON.stringify(batchRequests),
          }),
        },
        `BatchComments:${filterMode}:R${pageRound}`,
      );

      if (!res || res.status !== 200) {
        ctx.onLog(
          "warn",
          `BatchComments [${filterMode}] failed (HTTP ${res?.status ?? "network"}) — ${pendingPages.length} Reel(s) left unlocked for retry.`,
        );
        for (const p of pendingPages) failedMediaIds.add(p.mediaId);
        break;
      }

      let batchResponses: Array<{ code?: number; body?: string }> = [];
      try {
        batchResponses = JSON.parse(res.text) as Array<{ code?: number; body?: string }>;
      } catch {
        ctx.onLog("warn", `BatchComments [${filterMode}] JSON parse error — leaving chunk unlocked for retry.`);
        for (const p of pendingPages) failedMediaIds.add(p.mediaId);
        break;
      }

      const nextPending: Array<{ mediaId: string; after: string | null }> = [];
      for (let i = 0; i < pendingPages.length; i++) {
        const mediaId = pendingPages[i].mediaId;
        const respItem = batchResponses[i];
        if (!rawByIdByMedia[mediaId]) rawByIdByMedia[mediaId] = {};
        if (!respItem || respItem.code !== 200 || !respItem.body) {
          failedMediaIds.add(mediaId);
          ctx.onLog(
            "warn",
            `[Batch sub-error ${filterMode}] Media ${mediaId} HTTP ${respItem?.code ?? "missing"}: ${String(respItem?.body || "").slice(0, 140)}`,
          );
          continue;
        }

        if (filterMode === "toplevel") topSucceeded.add(mediaId);
        else streamSucceeded.add(mediaId);

        try {
          const bodyJson = JSON.parse(respItem.body) as {
            data?: FbComment[];
            summary?: { total_count?: number };
            paging?: { next?: string; cursors?: { after?: string } };
          };
          const data = bodyJson.data || [];
          if (filterMode === "toplevel") {
            if (typeof bodyJson.summary?.total_count === "number") {
              topSummaryByMedia.set(mediaId, bodyJson.summary.total_count);
            }
            topFetchedCountByMedia.set(mediaId, (topFetchedCountByMedia.get(mediaId) || 0) + data.length);
          }

          let unseenTopLevelOnPage = 0;
          let unseenAnyOnPage = 0;

          for (const c of data) {
            const cid = String(c.id || "").trim();
            if (!cid) continue;
            const prev = rawByIdByMedia[mediaId][cid];
            if (!prev) {
              rawByIdByMedia[mediaId][cid] = c;
            } else {
              if ((!prev.comments?.data?.length) && c.comments?.data?.length) prev.comments = c.comments;
              if (!prev.from && c.from) prev.from = c.from;
              if (!prev.parent && c.parent) prev.parent = c.parent;
            }
            const isSub = Boolean(c.parent?.id);
            const isAdmin = Boolean(c.from?.id && String(c.from.id) === ctx.config.pageId);
            if (!processedIds.has(cid) && !isSub && !isAdmin) {
              unseenAnyOnPage++;
              unseenTopLevelOnPage++;
            }
          }

          const afterCursor = bodyJson.paging?.cursors?.after;
          const shouldContinue = shouldContinueCommentPagination({
            filterMode,
            hasNext: Boolean(bodyJson.paging?.next && afterCursor),
            pageRound,
            unseenTopLevelOnPage,
            unseenAnyOnPage,
            forceDeepScan,
            reportedSummaryTotal: topSummaryByMedia.get(mediaId),
            loggedCountForMedia: loggedCountByMedia?.get(mediaId) || 0,
            fetchedCountSoFar: topFetchedCountByMedia.get(mediaId) || 0,
            maxPages: 12,
          });
          if (shouldContinue && afterCursor) {
            nextPending.push({ mediaId, after: afterCursor });
          }
        } catch {
          failedMediaIds.add(mediaId);
        }
      }

      pendingPages = nextPending;
      if (pendingPages.length > 0) {
        await sleep(Math.max(ctx.config.requestDelayMs, 200));
      }
    }

    if (dualFilter && filterMode === "toplevel" && !ctx.throttled) {
      await sleep(Math.max(ctx.config.requestDelayMs, 200));
    }
  }

  for (const rawId of mediaIds) {
    const cleanId = rawId.trim();
    const allFiltersOk =
      !failedMediaIds.has(cleanId) &&
      topSucceeded.has(cleanId) &&
      (!dualFilter || streamSucceeded.has(cleanId));
    if (allFiltersOk) {
      succeededMediaIds.add(cleanId);
    }
  }

  for (const id of mediaIds) {
    const cleanId = id.trim();
    const rawList = Object.values(rawByIdByMedia[cleanId] || {});
    const pageRepliedParentIds = new Set<string>();

    for (const c of rawList) {
      if (c.from && String(c.from.id) === ctx.config.pageId && c.parent?.id) {
        pageRepliedParentIds.add(String(c.parent.id));
      }
    }

    const filteredNew: FbComment[] = [];
    for (const c of rawList) {
      const cid = String(c.id || "").trim();
      if (!cid || c.parent?.id) continue;

      if (c.from && String(c.from.id) === ctx.config.pageId) {
        if (!processedIds.has(cid)) {
          processedIds.add(cid);
          autoLogged.push({
            commentId: cid,
            mediaId: id,
            userName: "QuizLab Défi",
            userComment: String(c.message || "").trim(),
            verdict: "SKIPPED_ADMIN",
            created_time: c.created_time,
          });
        }
        continue;
      }

      if (processedIds.has(cid)) continue;

      if (pageRepliedParentIds.has(cid) || hasQuizLabReplied(c, ctx.config.pageId)) {
        processedIds.add(cid);
        autoLogged.push({
          commentId: cid,
          mediaId: id,
          userName: c.from?.name || "Follower",
          userComment: String(c.message || "").trim(),
          verdict: "ALREADY_REPLIED",
          created_time: c.created_time,
        });
        continue;
      }

      filteredNew.push(c);
    }

    byMedia[id] = filteredNew;
  }

  return { byMedia, autoLogged, succeededMediaIds, failedMediaIds };
}

export async function replyAndLikeBatch(
  ctx: FbContext,
  items: Array<{ commentId: string; fullReplyText: string }>,
): Promise<Array<"OK" | "RETRY_LATER" | "PERMANENT_ERROR">> {
  const statuses: Array<"OK" | "RETRY_LATER" | "PERMANENT_ERROR"> = items.map(() => "RETRY_LATER");
  if (items.length === 0) return statuses;

  const batchRequests: Array<{ method: string; relative_url: string; body?: string }> = [];
  for (const entry of items) {
    const cidEnc = encodeURIComponent(entry.commentId.trim());
    batchRequests.push({
      method: "POST",
      relative_url: `${cidEnc}/comments`,
      body: `message=${encodeURIComponent(entry.fullReplyText)}`,
    });
    batchRequests.push({
      method: "POST",
      relative_url: `${cidEnc}/likes`,
    });
  }

  const res = await safeGraphFetch(
    ctx,
    buildGraphRootUrl(ctx.config.graphApiVersion),
    {
      method: "POST",
      body: new URLSearchParams({
        access_token: ctx.config.pageAccessToken,
        include_headers: "false",
        batch: JSON.stringify(batchRequests),
      }),
    },
    `BatchReplyLike:${items.length}`,
  );

  if (!res || res.status !== 200) {
    ctx.onLog(
      "warn",
      `BatchReplyLike failed (HTTP ${res?.status ?? "network error"}) — ${items.length} comment(s) kept PENDING for retry.`,
    );
    return statuses;
  }

  const extractMetaErr = (body?: string): string => {
    if (!body) return "";
    try {
      const parsed = JSON.parse(body) as { error?: { message?: string; code?: number } };
      if (parsed.error?.message) {
        return ` (code ${parsed.error.code ?? "?"}: ${parsed.error.message.slice(0, 140)})`;
      }
    } catch {
      // ignore non-JSON
    }
    return "";
  };

  try {
    const batchResponses = JSON.parse(res.text) as Array<{ code?: number; body?: string }>;
    for (let i = 0; i < items.length; i++) {
      const replyResp = batchResponses[i * 2];
      if (!replyResp) {
        statuses[i] = "RETRY_LATER";
        ctx.onLog("warn", `Missing reply sub-response on ${items[i].commentId}; kept PENDING for retry.`);
        continue;
      }
      if (replyResp.code === 200) {
        statuses[i] = "OK";
      } else if (isMetaTransientError(replyResp.code || 0, replyResp.body || "")) {
        statuses[i] = "RETRY_LATER";
        ctx.onLog(
          "warn",
          `Transient reply error on ${items[i].commentId}: HTTP ${replyResp.code}${extractMetaErr(replyResp.body)} — kept PENDING for retry.`,
        );
      } else {
        statuses[i] = "PERMANENT_ERROR";
        ctx.onLog(
          "warn",
          `Permanent reply error on ${items[i].commentId}: HTTP ${replyResp.code}${extractMetaErr(replyResp.body)}`,
        );
      }
    }
  } catch (err) {
    ctx.onLog("warn", `BatchReplyLike parse error: ${err instanceof Error ? err.message : String(err)}`);
  }

  return statuses;
}

/**
 * Looks up each comment's authoritative Facebook Post/Reel Media ID directly from Meta Graph API
 * (`object{id}` and `permalink_url` fallback), useful for repairing REPLY_ERROR comments whose
 * spreadsheet Media ID was rounded, truncated, or missing digits.
 */
export async function resolveCommentMediaIdsBatch(
  ctx: FbContext,
  commentIds: string[],
): Promise<Record<string, { objectId: string | null; permalinkUrl: string | null; error?: string }>> {
  const results: Record<string, { objectId: string | null; permalinkUrl: string | null; error?: string }> = {};
  const uniqueIds = Array.from(new Set(commentIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) return results;

  const BATCH_SIZE = 50;
  for (let i = 0; i < uniqueIds.length; i += BATCH_SIZE) {
    if (ctx.throttled) break;
    const chunk = uniqueIds.slice(i, i + BATCH_SIZE);
    const batchRequests = chunk.map((cid) => ({
      method: "GET",
      relative_url: `${encodeURIComponent(cid)}?fields=id,object{id},permalink_url`,
    }));

    const res = await safeGraphFetch(
      ctx,
      buildGraphRootUrl(ctx.config.graphApiVersion),
      {
        method: "POST",
        body: new URLSearchParams({
          access_token: ctx.config.pageAccessToken,
          include_headers: "false",
          batch: JSON.stringify(batchRequests),
        }),
      },
      `ResolveCommentMedia:${chunk.length}`,
    );

    if (!res || res.status !== 200) break;

    try {
      const batchResponses = JSON.parse(res.text) as Array<{ code?: number; body?: string }>;
      for (let j = 0; j < chunk.length; j++) {
        const cid = chunk[j];
        const item = batchResponses[j];
        if (!item || !item.body) continue;
        if (item.code === 200) {
          try {
            const parsed = JSON.parse(item.body) as {
              object?: { id?: string };
              permalink_url?: string;
            };
            let objectId = parsed.object?.id ? String(parsed.object.id).trim() : null;
            const permalinkUrl = parsed.permalink_url ? String(parsed.permalink_url).trim() : null;
            if (!objectId && permalinkUrl) {
              const reelMatch = permalinkUrl.match(/\/(?:reel|videos|posts)\/(\d{8,})/);
              if (reelMatch) {
                objectId = `${ctx.config.pageId}_${reelMatch[1]}`;
              }
            }
            results[cid] = { objectId, permalinkUrl };
          } catch {
            results[cid] = { objectId: null, permalinkUrl: null, error: "Parse error" };
          }
        } else {
          let errMsg = `HTTP ${item.code}`;
          try {
            const parsed = JSON.parse(item.body) as { error?: { message?: string; code?: number } };
            if (parsed.error?.message) {
              errMsg = `HTTP ${item.code} (code ${parsed.error.code ?? "?"}: ${parsed.error.message.slice(0, 100)})`;
            }
          } catch {
            // keep HTTP code
          }
          results[cid] = { objectId: null, permalinkUrl: null, error: errMsg };
        }
      }
    } catch {
      break;
    }
  }

  return results;
}

async function runViewsBatch(
  ctx: FbContext,
  batchRequests: Array<{ method: string; relative_url: string }>,
  label: string,
): Promise<Array<{ code?: number; body?: string }> | null> {
  const res = await safeGraphFetch(
    ctx,
    buildGraphRootUrl(ctx.config.graphApiVersion),
    {
      method: "POST",
      body: new URLSearchParams({
        access_token: ctx.config.pageAccessToken,
        include_headers: "false",
        batch: JSON.stringify(batchRequests),
      }),
    },
    label,
  );
  if (!res || res.status !== 200) return null;
  try {
    const parsed = JSON.parse(res.text) as unknown;
    return Array.isArray(parsed) ? (parsed as Array<{ code?: number; body?: string }>) : null;
  } catch {
    return null;
  }
}

export async function fetchTotalViewsByMedia(
  ctx: FbContext,
  mediaIds: string[],
): Promise<{
  viewsByMedia: Record<string, number>;
  tier1Count: number;
  tier2Count: number;
  tier3Count: number;
}> {
  const liveIds = Array.from(new Set(mediaIds.filter((id) => !isAutoSyncPlaceholder(id))));
  const viewsByMedia: Record<string, number> = {};
  const BATCH_SIZE = 50;

  // Tier 1: post_media_view
  for (let i = 0; i < liveIds.length; i += BATCH_SIZE) {
    if (ctx.throttled) break;
    const chunk = liveIds.slice(i, i + BATCH_SIZE);
    const reqs = chunk.map((id) => ({
      method: "GET",
      relative_url: `${id}/insights?metric=post_media_view&period=lifetime`,
    }));
    const res = await runViewsBatch(ctx, reqs, "views:post_media_view");
    if (!res) break;
    for (let j = 0; j < chunk.length; j++) {
      const item = res[j];
      if (item?.code === 200 && item.body) {
        try {
          const val = extractInsightMetricValue(JSON.parse(item.body), ["post_media_view"]);
          if (val !== null) viewsByMedia[chunk[j]] = val;
        } catch {
          // Skip malformed sub-response
        }
      }
    }
    if (i + BATCH_SIZE < liveIds.length) await sleep(ctx.config.requestDelayMs);
  }
  const tier1Count = Object.keys(viewsByMedia).length;

  // Tier 2: video_insights
  let tier2Count = 0;
  let missingIds = liveIds.filter((id) => viewsByMedia[id] === undefined);
  if (missingIds.length > 0 && !ctx.throttled) {
    const postToVideo: Record<string, string> = {};
    for (let i = 0; i < missingIds.length; i += BATCH_SIZE) {
      const chunk = missingIds.slice(i, i + BATCH_SIZE);
      const reqs = chunk.map((id) => ({
        method: "GET",
        relative_url: `${id}?fields=attachments{target{id}}`,
      }));
      const res = await runViewsBatch(ctx, reqs, "views:resolveVideoIds");
      if (!res) break;
      for (let j = 0; j < chunk.length; j++) {
        const item = res[j];
        if (item?.code === 200 && item.body) {
          try {
            const parsed = JSON.parse(item.body) as {
              attachments?: { data?: Array<{ target?: { id?: string } }> };
            };
            const vid = parsed.attachments?.data?.[0]?.target?.id;
            if (vid) postToVideo[chunk[j]] = String(vid).trim();
          } catch {
            // Skip malformed sub-response
          }
        }
      }
    }

    const videoIds = Array.from(new Set(Object.values(postToVideo)));
    const priority = ["fb_reels_total_plays", "blue_reels_play_count", "total_video_views"];
    const videoViews: Record<string, number> = {};

    for (let i = 0; i < videoIds.length; i += BATCH_SIZE) {
      const chunk = videoIds.slice(i, i + BATCH_SIZE);
      const reqs = chunk.map((vid) => ({
        method: "GET",
        relative_url: `${vid}/video_insights?metric=${encodeURIComponent(priority.join(","))}&period=lifetime`,
      }));
      const res = await runViewsBatch(ctx, reqs, "views:video_insights");
      if (!res) break;
      for (let j = 0; j < chunk.length; j++) {
        const item = res[j];
        if (item?.code === 200 && item.body) {
          try {
            const val = extractInsightMetricValue(JSON.parse(item.body), priority);
            if (val !== null) videoViews[chunk[j]] = val;
          } catch {
            // Skip malformed sub-response
          }
        }
      }
    }

    for (const postId of missingIds) {
      const vid = postToVideo[postId];
      if (vid && videoViews[vid] !== undefined) {
        viewsByMedia[postId] = videoViews[vid];
        tier2Count++;
      }
    }
  }

  // Tier 3: post_video_views fallback
  let tier3Count = 0;
  missingIds = liveIds.filter((id) => viewsByMedia[id] === undefined);
  for (let i = 0; i < missingIds.length; i += BATCH_SIZE) {
    if (ctx.throttled) break;
    const chunk = missingIds.slice(i, i + BATCH_SIZE);
    const reqs = chunk.map((id) => ({
      method: "GET",
      relative_url: `${id}/insights?metric=post_video_views&period=lifetime`,
    }));
    const res = await runViewsBatch(ctx, reqs, "views:post_video_views");
    if (!res) break;
    for (let j = 0; j < chunk.length; j++) {
      const item = res[j];
      if (item?.code === 200 && item.body) {
        try {
          const val = extractInsightMetricValue(JSON.parse(item.body), ["post_video_views"]);
          if (val !== null) {
            viewsByMedia[chunk[j]] = val;
            tier3Count++;
          }
        } catch {
          // Skip malformed sub-response
        }
      }
    }
  }

  return { viewsByMedia, tier1Count, tier2Count, tier3Count };
}
