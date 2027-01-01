import {
  classifyMultiProbeError,
  extractInsightMetricValue,
  hasIgOwnerReplied,
  isIgOwnerIdentity,
  shouldContinueCommentPagination,
} from "../src/shared/quizEvaluator";

export interface IgConfig {
  accessToken: string;
  igUserId: string;
  igUsername: string;
  pageId: string;
  graphApiVersion: string;
  requestDelayMs: number;
}

export interface IgMediaItem {
  id: string;
  caption?: string;
  media_type?: string;
  media_product_type?: string;
  permalink?: string;
  timestamp?: string;
  like_count?: number;
  comments_count?: number;
}

export interface IgComment {
  id: string;
  text?: string;
  username?: string;
  timestamp?: string;
  from?: { id?: string; username?: string };
  replies?: {
    data?: Array<{
      id?: string;
      text?: string;
      username?: string;
      timestamp?: string;
      from?: { id?: string; username?: string };
    }>;
  };
}

export interface IgDeltaProbeInfo {
  totalCount: number;
  latestCommentId: string;
  latestCommentIds: string[];
}

export interface IgContext {
  config: IgConfig;
  throttled: boolean;
  onLog: (level: "info" | "warn" | "error", msg: string) => void;
}

let cachedResolvedAccount: { id: string; username: string; name?: string } | null = null;

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getEnvInstagramConfig(graphApiVersionFallback = "v27.0"): {
  accessToken: string;
  igUserId: string;
  igUsername: string;
  pageId: string;
  graphApiVersion: string;
  hasExplicitToken: boolean;
  isConfigured: boolean;
} {
  const explicitIgToken = (process.env.IG_ACCESS_TOKEN || "").trim();
  const fbToken = (process.env.FB_PAGE_ACCESS_TOKEN || "").trim();
  const accessToken = explicitIgToken || fbToken;
  const envAccountId = (process.env.IG_BUSINESS_ACCOUNT_ID || "").trim();
  const igUserId = envAccountId || cachedResolvedAccount?.id || "";
  const igUsername = (process.env.IG_USERNAME || cachedResolvedAccount?.username || "").trim();
  const pageId = (process.env.FB_PAGE_ID || "").trim();
  const graphApiVersion = (
    process.env.IG_GRAPH_API_VERSION ||
    process.env.FB_GRAPH_API_VERSION ||
    graphApiVersionFallback ||
    "v27.0"
  ).trim();

  return {
    accessToken,
    igUserId,
    igUsername,
    pageId,
    graphApiVersion,
    hasExplicitToken: Boolean(explicitIgToken),
    isConfigured: Boolean(accessToken),
  };
}

export function setCachedInstagramAccount(account: { id: string; username: string; name?: string } | null): void {
  cachedResolvedAccount = account;
}

function buildGraphRootUrl(version: string): string {
  const clean = /^v\d+\.\d+$/.test(version) ? version : "v27.0";
  return `https://graph.facebook.com/${clean}/`;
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
  ctx: IgContext,
  url: string,
  init: RequestInit,
  label: string,
): Promise<{ status: number; text: string } | null> {
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await fetch(url, init);
      const text = await res.text();
      if (
        res.status === 429 ||
        res.status === 500 ||
        res.status === 502 ||
        res.status === 503 ||
        res.status === 504
      ) {
        const backoffMs = 2000 * Math.pow(2, attempt);
        ctx.onLog(
          "warn",
          `[${label}] Transient HTTP ${res.status} (attempt ${attempt + 1}/${maxAttempts}). Backing off ${backoffMs}ms.`,
        );
        await sleep(backoffMs);
        continue;
      }
      if (isMetaTransientError(res.status, text) && attempt < maxAttempts - 1) {
        const backoffMs = 2000 * Math.pow(2, attempt);
        ctx.onLog(
          "warn",
          `[${label}] Meta rate-limit response (attempt ${attempt + 1}/${maxAttempts}). Backing off ${backoffMs}ms.`,
        );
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

export async function resolveInstagramAccount(
  ctx: IgContext,
): Promise<{ id: string; username: string; name?: string } | null> {
  if (!ctx.config.accessToken) return null;

  const root = buildGraphRootUrl(ctx.config.graphApiVersion);
  const tokenEnc = encodeURIComponent(ctx.config.accessToken);

  const inspectAccountId = async (id: string): Promise<{ id: string; username: string; name?: string } | null> => {
    const cleanId = id.trim();
    if (!cleanId) return null;
    const res = await safeGraphFetch(
      ctx,
      `${root}${encodeURIComponent(cleanId)}?fields=id,username,name&access_token=${tokenEnc}`,
      { method: "GET" },
      "ig:inspectAccount",
    );
    if (!res || res.status !== 200) return null;
    try {
      const parsed = JSON.parse(res.text) as { id?: string; username?: string; name?: string };
      if (parsed.id) {
        const info = {
          id: String(parsed.id).trim(),
          username: String(parsed.username || ctx.config.igUsername || "").trim(),
          name: parsed.name ? String(parsed.name).trim() : undefined,
        };
        setCachedInstagramAccount(info);
        return info;
      }
    } catch {
      // ignore parse failure
    }
    return null;
  };

  // 1. Explicit IG Business Account ID configured in env
  if (ctx.config.igUserId) {
    const verified = await inspectAccountId(ctx.config.igUserId);
    if (verified) return verified;
  }

  // 2. System User assigned Instagram accounts (works with instagram_basic without pages_read_engagement)
  const assignedRes = await safeGraphFetch(
    ctx,
    `${root}me/assigned_instagram_accounts?access_token=${tokenEnc}`,
    { method: "GET" },
    "ig:assignedAccounts",
  );
  if (assignedRes && assignedRes.status === 200) {
    try {
      const parsed = JSON.parse(assignedRes.text) as { data?: Array<{ id?: string }> };
      const firstId = parsed.data?.[0]?.id;
      if (firstId) {
        const verified = await inspectAccountId(firstId);
        if (verified) return verified;
      }
    } catch {
      // ignore
    }
  }

  // 3. Fallback via Facebook Page linked instagram_business_account
  if (ctx.config.pageId) {
    const pageRes = await safeGraphFetch(
      ctx,
      `${root}${encodeURIComponent(ctx.config.pageId)}?fields=${encodeURIComponent("instagram_business_account{id,username,name}")}&access_token=${tokenEnc}`,
      { method: "GET" },
      "ig:pageAccount",
    );
    if (pageRes && pageRes.status === 200) {
      try {
        const parsed = JSON.parse(pageRes.text) as {
          instagram_business_account?: { id?: string; username?: string; name?: string };
        };
        if (parsed.instagram_business_account?.id) {
          const info = {
            id: String(parsed.instagram_business_account.id).trim(),
            username: String(parsed.instagram_business_account.username || "").trim(),
            name: parsed.instagram_business_account.name,
          };
          setCachedInstagramAccount(info);
          return info;
        }
      } catch {
        // ignore
      }
    }
  }

  // 4. Fallback via me/accounts
  const accountsRes = await safeGraphFetch(
    ctx,
    `${root}me/accounts?fields=${encodeURIComponent("id,name,instagram_business_account{id,username,name}")}&access_token=${tokenEnc}`,
    { method: "GET" },
    "ig:meAccounts",
  );
  if (accountsRes && accountsRes.status === 200) {
    try {
      const parsed = JSON.parse(accountsRes.text) as {
        data?: Array<{ instagram_business_account?: { id?: string; username?: string; name?: string } }>;
      };
      const igAcc = parsed.data?.find((a) => a.instagram_business_account?.id)?.instagram_business_account;
      if (igAcc?.id) {
        const info = {
          id: String(igAcc.id).trim(),
          username: String(igAcc.username || "").trim(),
          name: igAcc.name,
        };
        setCachedInstagramAccount(info);
        return info;
      }
    } catch {
      // ignore
    }
  }

  return null;
}

export async function fetchAllInstagramMedia(
  ctx: IgContext,
  maxPages = 8,
  options?: {
    knownIgIds?: Set<string>;
    stopWhenKnown?: boolean;
    pageSize?: number;
  },
): Promise<IgMediaItem[]> {
  if (!ctx.config.igUserId) return [];
  const root = buildGraphRootUrl(ctx.config.graphApiVersion);
  const tokenEnc = encodeURIComponent(ctx.config.accessToken);
  const igEnc = encodeURIComponent(ctx.config.igUserId);
  const fields = encodeURIComponent(
    "id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count",
  );
  const limit = Math.min(50, Math.max(10, options?.pageSize ?? 25));
  const knownIgIds = options?.knownIgIds;
  const stopWhenKnown = Boolean(options?.stopWhenKnown && knownIgIds && knownIgIds.size > 0);

  const items: IgMediaItem[] = [];
  let afterCursor: string | null = null;

  for (let page = 0; page < maxPages; page++) {
    if (ctx.throttled) break;
    let url = `${root}${igEnc}/media?limit=${limit}&fields=${fields}&access_token=${tokenEnc}`;
    if (afterCursor) url += `&after=${encodeURIComponent(afterCursor)}`;

    const res = await safeGraphFetch(ctx, url, { method: "GET" }, `ig:media:p${page + 1}`);
    if (!res || res.status !== 200) break;

    try {
      const json = JSON.parse(res.text) as {
        data?: IgMediaItem[];
        paging?: { next?: string; cursors?: { after?: string } };
      };
      const pageItems = Array.isArray(json.data) ? json.data : [];
      items.push(...pageItems);

      // On routine cycles, stop as soon as we reach previously synced IG posts
      // so we don't paginate backwards through hundreds of old IG media items.
      if (stopWhenKnown && knownIgIds) {
        const hitKnown = pageItems.some((it) => Boolean(it.id && knownIgIds.has(String(it.id).trim())));
        if (hitKnown) break;
      }

      const nextAfter = json.paging?.next ? json.paging?.cursors?.after : null;
      if (!nextAfter) break;
      afterCursor = nextAfter;
      if (page + 1 < maxPages) {
        await sleep(Math.max(ctx.config.requestDelayMs, 150));
      }
    } catch {
      break;
    }
  }

  return items;
}

export async function probeInstagramDeltaBatch(
  ctx: IgContext,
  igMediaIds: string[],
): Promise<{ results: Record<string, IgDeltaProbeInfo>; missingObjectIds: string[] }> {
  const results: Record<string, IgDeltaProbeInfo> = {};
  const missingObjectIds: string[] = [];
  if (igMediaIds.length === 0) return { results, missingObjectIds };

  const root = buildGraphRootUrl(ctx.config.graphApiVersion);
  const fields = "comments_count,comments.limit(10){id,timestamp}";

  const parseMulti = (text: string): boolean => {
    try {
      const json = JSON.parse(text) as Record<
        string,
        {
          comments_count?: number;
          comments?: { data?: Array<{ id?: string }> };
        }
      >;
      for (const igId of igMediaIds) {
        const node = json[igId];
        if (!node) continue;
        const latestCommentIds = Array.isArray(node.comments?.data)
          ? node.comments.data.map((d) => String(d?.id || "").trim()).filter(Boolean)
          : [];
        const totalCount =
          typeof node.comments_count === "number" ? node.comments_count : latestCommentIds.length;
        results[igId] = {
          totalCount,
          latestCommentId: latestCommentIds[0] || "",
          latestCommentIds,
        };
      }
      return true;
    } catch {
      return false;
    }
  };

  const res = await safeGraphFetch(
    ctx,
    root,
    {
      method: "POST",
      body: new URLSearchParams({
        method: "get",
        ids: igMediaIds.join(","),
        fields,
        access_token: ctx.config.accessToken,
      }),
    },
    `IgDeltaProbe:${igMediaIds.length}`,
  );

  if (res && res.status === 200 && parseMulti(res.text)) {
    return { results, missingObjectIds };
  }

  const errKind = res ? classifyMultiProbeError(res.status, res.text) : "OTHER";
  if (res) {
    ctx.onLog(
      "warn",
      errKind === "OBJECT_MISSING"
        ? "IG DeltaProbe chunk contains unavailable media IDs — isolating individual Reels via batch fallback."
        : `IG DeltaProbe multi-ID HTTP ${res.status}. Retrying with isolated batch.`,
    );
  }
  if (ctx.throttled) return { results, missingObjectIds };

  const FALLBACK_CHUNK = 50;
  for (let start = 0; start < igMediaIds.length; start += FALLBACK_CHUNK) {
    if (ctx.throttled) break;
    const chunk = igMediaIds.slice(start, start + FALLBACK_CHUNK);
    const batchRequests = chunk.map((id) => ({
      method: "GET",
      relative_url: `${id}?fields=${encodeURIComponent(fields)}`,
    }));
    const batchRes = await safeGraphFetch(
      ctx,
      root,
      {
        method: "POST",
        body: new URLSearchParams({
          access_token: ctx.config.accessToken,
          include_headers: "false",
          batch: JSON.stringify(batchRequests),
        }),
      },
      `IgDeltaProbeFallback:${chunk.length}`,
    );
    if (!batchRes || batchRes.status !== 200) continue;

    try {
      const responses = JSON.parse(batchRes.text) as Array<{ code?: number; body?: string }>;
      for (let i = 0; i < chunk.length; i++) {
        const item = responses[i];
        if (!item || item.code !== 200 || !item.body) {
          if (
            item &&
            (item.code === 400 || item.code === 404) &&
            classifyMultiProbeError(item.code, item.body || "") === "OBJECT_MISSING"
          ) {
            missingObjectIds.push(chunk[i]);
          }
          continue;
        }
        try {
          const parsed = JSON.parse(item.body) as {
            comments_count?: number;
            comments?: { data?: Array<{ id?: string }> };
          };
          const latestCommentIds = Array.isArray(parsed.comments?.data)
            ? parsed.comments.data.map((d) => String(d?.id || "").trim()).filter(Boolean)
            : [];
          const totalCount =
            typeof parsed.comments_count === "number"
              ? parsed.comments_count
              : latestCommentIds.length;
          results[chunk[i]] = {
            totalCount,
            latestCommentId: latestCommentIds[0] || "",
            latestCommentIds,
          };
        } catch {
          // ignore sub-parse error
        }
      }
    } catch {
      // ignore batch parse failure
    }
  }

  return { results, missingObjectIds };
}

export async function fetchNewInstagramCommentsBatch(
  ctx: IgContext,
  igMediaIds: string[],
  processedIds: Set<string>,
  options?: {
    forceDeepScan?: boolean;
    loggedCountByMedia?: Map<string, number>;
  },
): Promise<{
  byMedia: Record<string, IgComment[]>;
  autoLogged: Array<{
    commentId: string;
    mediaId: string;
    userName: string;
    userComment: string;
    verdict: string;
    timestamp?: string;
  }>;
  succeededMediaIds: Set<string>;
  failedMediaIds: Set<string>;
}> {
  const byMedia: Record<string, IgComment[]> = {};
  const autoLogged: Array<{
    commentId: string;
    mediaId: string;
    userName: string;
    userComment: string;
    verdict: string;
    timestamp?: string;
  }> = [];
  const rawByIdByMedia: Record<string, Record<string, IgComment>> = {};
  const succeededMediaIds = new Set<string>();
  const failedMediaIds = new Set<string>();
  if (igMediaIds.length === 0) return { byMedia, autoLogged, succeededMediaIds, failedMediaIds };

  const forceDeepScan = Boolean(options?.forceDeepScan);
  const loggedCountByMedia = options?.loggedCountByMedia;
  const fields = encodeURIComponent(
    "id,text,username,timestamp,from{id,username},replies.limit(50){id,text,username,timestamp,from{id,username}}",
  );
  const root = buildGraphRootUrl(ctx.config.graphApiVersion);

  let pendingPages = igMediaIds.map((id) => ({ mediaId: id.trim(), after: null as string | null }));
  let pageRound = 0;

  while (pendingPages.length > 0 && pageRound < 10) {
    if (ctx.throttled) {
      for (const p of pendingPages) failedMediaIds.add(p.mediaId);
      break;
    }
    pageRound++;

    const batchRequests = pendingPages.map((item) => {
      let relUrl = `${item.mediaId}/comments?limit=50&fields=${fields}`;
      if (item.after) relUrl += `&after=${encodeURIComponent(item.after)}`;
      return { method: "GET", relative_url: relUrl };
    });

    const res = await safeGraphFetch(
      ctx,
      root,
      {
        method: "POST",
        body: new URLSearchParams({
          access_token: ctx.config.accessToken,
          include_headers: "false",
          batch: JSON.stringify(batchRequests),
        }),
      },
      `IgBatchComments:R${pageRound}`,
    );

    if (!res || res.status !== 200) {
      for (const p of pendingPages) failedMediaIds.add(p.mediaId);
      ctx.onLog("warn", `IG BatchComments failed (HTTP ${res?.status ?? "network"}) — leaving chunk for retry.`);
      break;
    }

    let batchResponses: Array<{ code?: number; body?: string }> = [];
    try {
      batchResponses = JSON.parse(res.text) as Array<{ code?: number; body?: string }>;
    } catch {
      for (const p of pendingPages) failedMediaIds.add(p.mediaId);
      break;
    }

    const nextPending: Array<{ mediaId: string; after: string | null }> = [];
    for (let i = 0; i < pendingPages.length; i++) {
      const igId = pendingPages[i].mediaId;
      const resp = batchResponses[i];
      if (!rawByIdByMedia[igId]) rawByIdByMedia[igId] = {};

      if (!resp || resp.code !== 200 || !resp.body) {
        failedMediaIds.add(igId);
        ctx.onLog(
          "warn",
          `[IG sub-error] Media ${igId} HTTP ${resp?.code ?? "missing"}: ${String(resp?.body || "").slice(0, 140)}`,
        );
        continue;
      }

      succeededMediaIds.add(igId);

      try {
        const bodyJson = JSON.parse(resp.body) as {
          data?: IgComment[];
          paging?: { next?: string; cursors?: { after?: string } };
        };
        const data = bodyJson.data || [];
        let unseenTopLevelOnPage = 0;
        for (const c of data) {
          const cid = String(c.id || "").trim();
          if (!cid) continue;
          if (!rawByIdByMedia[igId][cid]) {
            rawByIdByMedia[igId][cid] = c;
          }
          if (!processedIds.has(cid)) {
            unseenTopLevelOnPage++;
          }
        }

        const afterCursor = bodyJson.paging?.cursors?.after;
        const shouldContinue = shouldContinueCommentPagination({
          filterMode: "toplevel",
          hasNext: Boolean(bodyJson.paging?.next && afterCursor),
          pageRound,
          unseenTopLevelOnPage,
          unseenAnyOnPage: unseenTopLevelOnPage,
          forceDeepScan,
          loggedCountForMedia: loggedCountByMedia?.get(igId) || 0,
          maxPages: 10,
        });

        if (shouldContinue && afterCursor) {
          nextPending.push({ mediaId: igId, after: afterCursor });
        }
      } catch {
        failedMediaIds.add(igId);
      }
    }

    pendingPages = nextPending;
    if (pendingPages.length > 0) {
      await sleep(Math.max(ctx.config.requestDelayMs, 200));
    }
  }

  for (const rawId of igMediaIds) {
    const cleanId = rawId.trim();
    if (failedMediaIds.has(cleanId)) succeededMediaIds.delete(cleanId);

    const rawList = Object.values(rawByIdByMedia[cleanId] || {});
    const filteredNew: IgComment[] = [];

    for (const c of rawList) {
      const cid = String(c.id || "").trim();
      if (!cid) continue;

      const isAdmin = isIgOwnerIdentity({
        fromId: c.from?.id,
        username: c.username || c.from?.username,
        igUserId: ctx.config.igUserId,
        igUsername: ctx.config.igUsername,
      });

      if (isAdmin) {
        if (!processedIds.has(cid)) {
          processedIds.add(cid);
          autoLogged.push({
            commentId: cid,
            mediaId: cleanId,
            userName: ctx.config.igUsername || "QuizLab Défi",
            userComment: String(c.text || "").trim(),
            verdict: "SKIPPED_ADMIN",
            timestamp: c.timestamp,
          });
        }
        continue;
      }

      if (processedIds.has(cid)) continue;

      if (hasIgOwnerReplied(c.replies?.data, ctx.config.igUserId, ctx.config.igUsername)) {
        processedIds.add(cid);
        autoLogged.push({
          commentId: cid,
          mediaId: cleanId,
          userName: c.username || c.from?.username || "Follower",
          userComment: String(c.text || "").trim(),
          verdict: "ALREADY_REPLIED",
          timestamp: c.timestamp,
        });
        continue;
      }

      filteredNew.push(c);
    }

    byMedia[cleanId] = filteredNew;
  }

  return { byMedia, autoLogged, succeededMediaIds, failedMediaIds };
}

export async function replyToInstagramCommentsBatch(
  ctx: IgContext,
  items: Array<{ commentId: string; fullReplyText: string }>,
): Promise<Array<"OK" | "RETRY_LATER" | "PERMANENT_ERROR">> {
  const statuses: Array<"OK" | "RETRY_LATER" | "PERMANENT_ERROR"> = items.map(() => "RETRY_LATER");
  if (items.length === 0) return statuses;

  const batchRequests = items.map((entry) => ({
    method: "POST",
    relative_url: `${encodeURIComponent(entry.commentId.trim())}/replies`,
    body: `message=${encodeURIComponent(entry.fullReplyText)}`,
  }));

  const res = await safeGraphFetch(
    ctx,
    buildGraphRootUrl(ctx.config.graphApiVersion),
    {
      method: "POST",
      body: new URLSearchParams({
        access_token: ctx.config.accessToken,
        include_headers: "false",
        batch: JSON.stringify(batchRequests),
      }),
    },
    `IgBatchReply:${items.length}`,
  );

  if (!res || res.status !== 200) {
    ctx.onLog(
      "warn",
      `IG BatchReply failed (HTTP ${res?.status ?? "network error"}) — ${items.length} comment(s) kept PENDING for retry.`,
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
      // ignore
    }
    return "";
  };

  try {
    const batchResponses = JSON.parse(res.text) as Array<{ code?: number; body?: string }>;
    for (let i = 0; i < items.length; i++) {
      const replyResp = batchResponses[i];
      if (!replyResp) {
        statuses[i] = "RETRY_LATER";
        continue;
      }
      if (replyResp.code === 200) {
        statuses[i] = "OK";
      } else if (isMetaTransientError(replyResp.code || 0, replyResp.body || "")) {
        statuses[i] = "RETRY_LATER";
        ctx.onLog(
          "warn",
          `IG transient reply error on ${items[i].commentId}: HTTP ${replyResp.code}${extractMetaErr(replyResp.body)} — kept PENDING for retry.`,
        );
      } else {
        statuses[i] = "PERMANENT_ERROR";
        ctx.onLog(
          "warn",
          `IG permanent reply error on ${items[i].commentId}: HTTP ${replyResp.code}${extractMetaErr(replyResp.body)}`,
        );
      }
    }
  } catch (err) {
    ctx.onLog("warn", `IG BatchReply parse error: ${err instanceof Error ? err.message : String(err)}`);
  }

  return statuses;
}

export async function fetchInstagramViewsBatch(
  ctx: IgContext,
  igMediaIds: string[],
): Promise<Record<string, number>> {
  const viewsByIgId: Record<string, number> = {};
  const uniqueIds = Array.from(new Set(igMediaIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) return viewsByIgId;

  const root = buildGraphRootUrl(ctx.config.graphApiVersion);
  const BATCH_SIZE = 50;
  const metrics = ["views", "plays", "reach"];

  for (let i = 0; i < uniqueIds.length; i += BATCH_SIZE) {
    if (ctx.throttled) break;
    const chunk = uniqueIds.slice(i, i + BATCH_SIZE);
    const batchRequests = chunk.map((id) => ({
      method: "GET",
      relative_url: `${id}/insights?metric=${encodeURIComponent(metrics.join(","))}`,
    }));

    const res = await safeGraphFetch(
      ctx,
      root,
      {
        method: "POST",
        body: new URLSearchParams({
          access_token: ctx.config.accessToken,
          include_headers: "false",
          batch: JSON.stringify(batchRequests),
        }),
      },
      `ig:views:${chunk.length}`,
    );
    if (!res || res.status !== 200) break;

    try {
      const batchResponses = JSON.parse(res.text) as Array<{ code?: number; body?: string }>;
      for (let j = 0; j < chunk.length; j++) {
        const item = batchResponses[j];
        if (item?.code === 200 && item.body) {
          try {
            const val = extractInsightMetricValue(JSON.parse(item.body), metrics);
            if (val !== null) viewsByIgId[chunk[j]] = val;
          } catch {
            // skip malformed sub-response
          }
        }
      }
    } catch {
      break;
    }

    if (i + BATCH_SIZE < uniqueIds.length) {
      await sleep(ctx.config.requestDelayMs);
    }
  }

  return viewsByIgId;
}
