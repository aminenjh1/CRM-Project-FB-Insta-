import type {
  AutomationRunRecord,
  DashboardSummary,
  EnvStatus,
  PlatformType,
  ReelRecord,
  RunLogEntry,
  SchedulerState,
} from "../src/shared/types";
import {
  buildCorrectTemplates,
  buildFacebookPostCaption,
  buildScrapeSummaryMessage,
  buildStreamRecentTopLevelChecks,
  buildWrongTemplates,
  computeNextOffsetRunTimestamp,
  evaluateUserComment,
  extractCaptionDeclaredAnswer,
  extractKeywordsFromCaption,
  findBestMatchingReelId,
  getIgDeltaStateKey,
  getInstagramSyncStrategy,
  getMediaSuffix,
  isAutoSyncPlaceholder,
  isDemoSeedMediaId,
  isGenericFallbackTemplates,
  letterToNum,
  matchCatalogReelToCaption,
  matchScheduledReelToCaption,
  mergeInstagramLinkFields,
  normalizeCommentTimestamp,
  resolveVerifiedReply,
  selectInstagramSyncCandidates,
  selectReelsToProbe,
  shouldProbeTriggerFullFetch,
  sortReelIdsNewestFirst,
} from "../src/shared/quizEvaluator";
import { cleanDuplicateData, loadStore, removeSeedTestCommentsNotInCatalog, saveStore } from "./store";
import {
  fetchAllPagePosts,
  fetchNewTopLevelCommentsBatch,
  fetchTotalViewsByMedia,
  getEnvFacebookConfig,
  probeReelsDeltaBatch,
  replyAndLikeBatch,
  resolveCommentMediaIdsBatch,
  type FbContext,
} from "./facebook";
import {
  fetchAllInstagramMedia,
  fetchInstagramViewsBatch,
  fetchNewInstagramCommentsBatch,
  getEnvInstagramConfig,
  probeInstagramDeltaBatch,
  replyToInstagramCommentsBatch,
  resolveInstagramAccount,
  type IgContext,
} from "./instagram";
import { generateHumanRepliesBatchWithGemini, hasGeminiKey } from "./gemini";

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getCommentPlatform(c: { platform?: PlatformType }): PlatformType {
  return c.platform === "INSTAGRAM" ? "INSTAGRAM" : "FACEBOOK";
}

function getRunPlatform(r: { platform?: PlatformType }): PlatformType {
  return r.platform === "INSTAGRAM" ? "INSTAGRAM" : "FACEBOOK";
}

export class AutomationEngine {
  private isRunning = false;
  private currentRunId: string | null = null;
  private currentPhase: string | null = null;
  private currentPlatform: PlatformType | null = null;

  private nextRunAtMs: number | null = null;
  private igNextRunAtMs: number | null = null;
  private fbTimer: NodeJS.Timeout | null = null;
  private igTimer: NodeJS.Timeout | null = null;

  private queuedScheduledPlatforms: PlatformType[] = [];
  private forceDeepScanNextFb = false;
  private forceDeepScanNextIg = false;

  public start(): void {
    const store = loadStore();
    let recovered = false;
    const nowIso = new Date().toISOString();
    for (const run of store.runs) {
      if (run.status === "RUNNING") {
        run.status = "PARTIAL";
        run.finishedAt = nowIso;
        run.logs.push({
          timestamp: nowIso,
          level: "warn",
          phase: "DONE",
          message: "Previous cycle was interrupted by a server restart.",
        });
        recovered = true;
      }
    }
    if (getEnvFacebookConfig(store.settings.graphApiVersion).isConfigured) {
      if (this.deactivateSeedDemoReelsForLive(store) > 0) {
        recovered = true;
      }
    }
    if (removeSeedTestCommentsNotInCatalog(store, false) > 0) {
      recovered = true;
    }
    if (recovered) saveStore(store);

    if (store.settings.autoRunEnabled) {
      this.scheduleNextFor("FACEBOOK", Date.now());
    }
    if (store.settings.igAutoRunEnabled) {
      this.scheduleNextFor("INSTAGRAM", Date.now());
    }

    // Warm IG account username/ID cache non-blocking if token is present
    const igEnv = getEnvInstagramConfig(store.settings.graphApiVersion);
    if (igEnv.isConfigured && !igEnv.igUsername) {
      const igCtx: IgContext = {
        config: {
          accessToken: igEnv.accessToken,
          igUserId: igEnv.igUserId,
          igUsername: igEnv.igUsername,
          pageId: igEnv.pageId,
          graphApiVersion: igEnv.graphApiVersion,
          requestDelayMs: store.settings.requestDelayMs,
        },
        throttled: false,
        onLog: () => {},
      };
      void resolveInstagramAccount(igCtx);
    }
  }

  private deactivateSeedDemoReelsForLive(store: ReturnType<typeof loadStore>): number {
    let count = 0;
    const nowIso = new Date().toISOString();
    for (const r of store.reels) {
      if ((r.source === "SEED" || isDemoSeedMediaId(r.mediaId)) && !isAutoSyncPlaceholder(r.mediaId) && r.active) {
        r.active = false;
        r.pauseReason = "Sample demo Reel (skipped in LIVE mode)";
        r.updatedAt = nowIso;
        count++;
      }
    }
    return count;
  }

  public stop(): void {
    if (this.fbTimer) {
      clearTimeout(this.fbTimer);
      this.fbTimer = null;
    }
    if (this.igTimer) {
      clearTimeout(this.igTimer);
      this.igTimer = null;
    }
    this.nextRunAtMs = null;
    this.igNextRunAtMs = null;
    this.queuedScheduledPlatforms = [];
  }

  public rescheduleAfterSettingsChange(): void {
    const store = loadStore();
    if (!this.isRunning) {
      this.scheduleNextFor("FACEBOOK", Date.now(), store);
      this.scheduleNextFor("INSTAGRAM", Date.now(), store);
      return;
    }
    // While running, update the idle platform's timer cleanly; active platform reschedules on finish
    if (this.currentPlatform !== "FACEBOOK") {
      this.scheduleNextFor("FACEBOOK", Date.now(), store);
    }
    if (this.currentPlatform !== "INSTAGRAM") {
      this.scheduleNextFor("INSTAGRAM", Date.now(), store);
    }
  }

  private scheduleNextFor(
    platform: PlatformType,
    referenceMs: number,
    existingStore?: ReturnType<typeof loadStore>,
  ): void {
    const store = existingStore || loadStore();
    const isIg = platform === "INSTAGRAM";
    const enabled = isIg ? store.settings.igAutoRunEnabled : store.settings.autoRunEnabled;
    const intervalMinutes = isIg ? store.settings.igIntervalMinutes : store.settings.intervalMinutes;
    const offsetMinutes = isIg ? store.settings.igOffsetMinutes : 0;

    if (isIg) {
      if (this.igTimer) {
        clearTimeout(this.igTimer);
        this.igTimer = null;
      }
      if (!enabled) {
        this.igNextRunAtMs = null;
        return;
      }
    } else {
      if (this.fbTimer) {
        clearTimeout(this.fbTimer);
        this.fbTimer = null;
      }
      if (!enabled) {
        this.nextRunAtMs = null;
        return;
      }
    }

    const nowMs = Date.now();
    let nextMs = computeNextOffsetRunTimestamp(Math.max(referenceMs, nowMs), intervalMinutes, offsetMinutes);
    if (nextMs - nowMs < 2000) {
      nextMs = computeNextOffsetRunTimestamp(nextMs, intervalMinutes, offsetMinutes);
    }
    const delayMs = Math.max(1000, nextMs - nowMs);

    const timerHandle = setTimeout(() => {
      if (this.isRunning) {
        if (!this.queuedScheduledPlatforms.includes(platform)) {
          this.queuedScheduledPlatforms.push(platform);
        }
        return;
      }
      void this.runCycle("SCHEDULED", undefined, platform);
    }, delayMs);

    if (isIg) {
      this.igNextRunAtMs = nextMs;
      this.igTimer = timerHandle;
    } else {
      this.nextRunAtMs = nextMs;
      this.fbTimer = timerHandle;
    }
  }

  public getEnvStatus(): EnvStatus {
    const store = loadStore();
    const fb = getEnvFacebookConfig(store.settings.graphApiVersion);
    const ig = getEnvInstagramConfig(store.settings.graphApiVersion);
    const maskId = (id: string) =>
      id ? (id.length > 8 ? `${id.slice(0, 4)}…${id.slice(-4)}` : id) : "";
    return {
      hasGeminiKey: hasGeminiKey(),
      hasFacebookToken: Boolean(fb.pageAccessToken),
      hasPageId: Boolean(fb.pageId),
      pageIdPreview: maskId(fb.pageId),
      hasInstagramToken: Boolean(ig.accessToken),
      hasInstagramAccount: Boolean(ig.igUserId),
      igAccountIdPreview: maskId(ig.igUserId),
      igUsername: ig.igUsername,
      igMode: ig.isConfigured ? "LIVE" : "DRY_RUN",
      graphApiVersion: fb.graphApiVersion,
      mode: fb.isConfigured ? "LIVE" : "DRY_RUN",
    };
  }

  public getSchedulerState(): SchedulerState {
    const store = loadStore();
    return {
      isRunning: this.isRunning,
      currentRunId: this.currentRunId,
      currentPhase: this.currentPhase,
      currentPlatform: this.currentPlatform,
      autoRunEnabled: store.settings.autoRunEnabled,
      intervalMinutes: store.settings.intervalMinutes,
      lastRunAt: store.meta.lastRunAt,
      lastRunFinishedAt: store.meta.lastRunFinishedAt,
      nextRunAt: this.nextRunAtMs ? new Date(this.nextRunAtMs).toISOString() : null,
      igAutoRunEnabled: store.settings.igAutoRunEnabled,
      igIntervalMinutes: store.settings.igIntervalMinutes,
      igOffsetMinutes: store.settings.igOffsetMinutes,
      igLastRunAt: store.meta.igLastRunAt ?? null,
      igLastRunFinishedAt: store.meta.igLastRunFinishedAt ?? null,
      igNextRunAt: this.igNextRunAtMs ? new Date(this.igNextRunAtMs).toISOString() : null,
      lastViewsSyncAt: store.meta.lastViewsSyncAt,
      lastCleanupAt: store.meta.lastCleanupAt,
      olderReelsScanCursor: store.meta.olderReelsScanCursor,
      igOlderReelsScanCursor: store.meta.igOlderReelsScanCursor ?? 0,
      igInitialSyncCompleted: Boolean(store.meta.igInitialSyncCompleted),
    };
  }

  public getDashboardSummary(): DashboardSummary {
    const store = loadStore();
    const liveReels = store.reels.filter((r) => !isAutoSyncPlaceholder(r.mediaId));
    const activeReels = liveReels.filter((r) => r.active);
    const placeholderReels = store.reels.filter((r) => isAutoSyncPlaceholder(r.mediaId));
    const igLinkedReels = store.reels.filter((r) => Boolean(r.igMediaId?.trim()));
    const igActiveReels = igLinkedReels.filter((r) => r.active && Boolean(r.correctOption));
    const totalViews = store.reels.reduce((sum, r) => sum + (r.views || 0), 0);

    let fbCommentsCount = 0;
    let igCommentsCount = 0;
    let pendingCount = 0;
    let repliedCount = 0;
    let correctCount = 0;
    let wrongCount = 0;
    let ignoredCount = 0;
    let errorCount = 0;

    for (const c of store.processedComments) {
      if (getCommentPlatform(c) === "INSTAGRAM") igCommentsCount++;
      else fbCommentsCount++;

      const v = c.verdict.toUpperCase();
      if (v === "PENDING") pendingCount++;
      else if (v.startsWith("CORRECT")) {
        correctCount++;
        repliedCount++;
      } else if (v.startsWith("WRONG")) {
        wrongCount++;
        repliedCount++;
      } else if (v === "IGNORED" || v === "IGNORE") ignoredCount++;
      else if (v === "REPLY_ERROR") errorCount++;
    }

    const latestRun = store.runs[0] || null;
    const latestIgRun = store.runs.find((r) => getRunPlatform(r) === "INSTAGRAM") || null;

    return {
      totalReels: store.reels.length,
      liveReels: liveReels.length,
      activeReels: activeReels.length,
      placeholderReels: placeholderReels.length,
      igLinkedReels: igLinkedReels.length,
      igActiveReels: igActiveReels.length,
      totalViews,
      totalCommentsLogged: store.processedComments.length,
      fbCommentsCount,
      igCommentsCount,
      pendingCount,
      repliedCount,
      correctCount,
      wrongCount,
      ignoredCount,
      errorCount,
      deltaFingerprintsCount: Object.keys(store.deltaState).length,
      scheduler: this.getSchedulerState(),
      settings: store.settings,
      env: this.getEnvStatus(),
      latestRun,
      latestIgRun,
    };
  }

  public startCycleInBackground(
    trigger: "SCHEDULED" | "MANUAL" | "VIEWS_SYNC" = "MANUAL",
    platform: PlatformType = "FACEBOOK",
  ): { started: boolean; runId?: string; reason?: string } {
    if (this.isRunning) {
      return {
        started: false,
        reason: `A ${this.currentPlatform === "INSTAGRAM" ? "Instagram" : "Facebook"} automation cycle is already running.`,
      };
    }
    const startMs = Date.now();
    const runId = `run_${startMs}_${Math.random().toString(36).slice(2, 6)}`;
    void this.runCycle(trigger, runId, platform);
    return { started: true, runId };
  }

  public async runCycle(
    trigger: "SCHEDULED" | "MANUAL" | "VIEWS_SYNC" = "MANUAL",
    presetRunId?: string,
    platform: PlatformType = "FACEBOOK",
  ): Promise<{ started: boolean; run?: AutomationRunRecord; reason?: string }> {
    if (this.isRunning) {
      return {
        started: false,
        reason: `A ${this.currentPlatform === "INSTAGRAM" ? "Instagram" : "Facebook"} automation cycle is already running.`,
      };
    }

    if (platform === "INSTAGRAM") {
      return this.runInstagramCycle(trigger, presetRunId);
    }
    return this.runFacebookCycle(trigger, presetRunId);
  }

  private async runFacebookCycle(
    trigger: "SCHEDULED" | "MANUAL" | "VIEWS_SYNC",
    presetRunId?: string,
  ): Promise<{ started: boolean; run?: AutomationRunRecord; reason?: string }> {
    const store = loadStore();
    const fbEnv = getEnvFacebookConfig(store.settings.graphApiVersion);
    const isLive = fbEnv.isConfigured;

    if (this.fbTimer) {
      clearTimeout(this.fbTimer);
      this.fbTimer = null;
    }

    this.isRunning = true;
    const forceDeepScan = this.forceDeepScanNextFb;
    this.forceDeepScanNextFb = false;
    const startMs = Date.now();
    const runId = presetRunId || `run_${startMs}_${Math.random().toString(36).slice(2, 6)}`;
    this.currentRunId = runId;
    this.currentPhase = "INIT";
    this.currentPlatform = "FACEBOOK";

    const runRecord: AutomationRunRecord = {
      id: runId,
      platform: "FACEBOOK",
      trigger,
      mode: isLive ? "LIVE" : "DRY_RUN",
      status: "RUNNING",
      startedAt: new Date(startMs).toISOString(),
      finishedAt: null,
      durationMs: 0,
      liveReels: 0,
      probedCount: 0,
      changedCount: 0,
      newlyQueued: 0,
      answeredAndLiked: 0,
      ignoredCount: 0,
      viewsUpdated: 0,
      throttled: false,
      geminiExhausted: false,
      errorMessage: null,
      logs: [],
    };

    const addLog = (level: "info" | "warn" | "error", phase: RunLogEntry["phase"], message: string) => {
      runRecord.logs.push({
        timestamp: new Date().toISOString(),
        level,
        phase,
        message,
      });
    };

    const setPhase = (phase: RunLogEntry["phase"]) => {
      this.currentPhase = phase;
      saveStore(store);
    };

    store.meta.lastRunAt = runRecord.startedAt;
    store.runs.unshift(runRecord);
    if (store.runs.length > 50) store.runs = store.runs.slice(0, 50);
    saveStore(store);

    const fbCtx: FbContext = {
      config: {
        pageId: fbEnv.pageId,
        pageAccessToken: fbEnv.pageAccessToken,
        graphApiVersion: fbEnv.graphApiVersion,
        requestDelayMs: store.settings.requestDelayMs,
      },
      throttled: false,
      onLog: (level, msg) => addLog(level, (this.currentPhase as RunLogEntry["phase"]) || "INIT", msg),
    };

    try {
      if (trigger === "VIEWS_SYNC") {
        setPhase("VIEWS");
        const liveIds = store.reels
          .filter((r) => !isAutoSyncPlaceholder(r.mediaId))
          .map((r) => r.mediaId);
        runRecord.liveReels = liveIds.length;

        if (!isLive) {
          addLog("warn", "VIEWS", "Dry-run mode: configure FB_PAGE_ID and FB_PAGE_ACCESS_TOKEN in server environment to fetch live Meta Insights.");
          runRecord.status = "COMPLETED";
        } else {
          const { viewsByMedia, tier1Count, tier2Count, tier3Count } = await fetchTotalViewsByMedia(fbCtx, liveIds);
          let updated = 0;
          for (const reel of store.reels) {
            if (viewsByMedia[reel.mediaId] !== undefined) {
              reel.views = viewsByMedia[reel.mediaId];
              reel.updatedAt = new Date().toISOString();
              updated++;
            }
          }
          runRecord.probedCount = liveIds.length;
          runRecord.viewsUpdated = updated;
          store.meta.lastViewsSyncAt = new Date().toISOString();
          addLog(
            "info",
            "VIEWS",
            `Updated ${updated}/${liveIds.length} live Media IDs (post_media_view: ${tier1Count}, video_insights: ${tier2Count}, post_video_views: ${tier3Count}).`,
          );
          runRecord.status = fbCtx.throttled ? "PARTIAL" : "COMPLETED";
        }
      } else {
        addLog(
          "info",
          "INIT",
          `Starting Facebook ${trigger.toLowerCase()} cycle (${runRecord.mode} mode · schedule: every ${store.settings.intervalMinutes} min on the clock).`,
        );

        setPhase("CLEANUP");
        if (isLive) {
          this.deactivateSeedDemoReelsForLive(store);
        }
        const cleanupStats = cleanDuplicateData(store, false);
        addLog(
          "info",
          "CLEANUP",
          `Hygiene check complete: ${cleanupStats.removedDuplicateReels} duplicate Reel(s) merged, ${cleanupStats.removedLinkedPlaceholders} stale AUTO_SYNC removed, ${cleanupStats.reactivatedReels} ready Reel(s) reactivated, ${cleanupStats.removedReelTemplates} extra template(s) trimmed, ${cleanupStats.removedCommentDuplicates} duplicate comment log(s) removed.`,
        );
        saveStore(store);

        if (isLive) {
          setPhase("SYNC");
          const syncStats = await this.syncRecentReels(fbCtx, store, forceDeepScan ? 50 : 25);
          addLog(
            "info",
            "SYNC",
            `Synced published Reels: ${syncStats.linkedCount} AUTO_SYNC placeholder(s) linked, ${syncStats.addedCount} new Reel(s) appended, ${syncStats.remainingPlaceholders} scheduled placeholder(s) still waiting to publish.`,
          );
          saveStore(store);
        } else {
          addLog(
            "warn",
            "SYNC",
            "Facebook credentials not set in server environment (FB_PAGE_ID / FB_PAGE_ACCESS_TOKEN). Running local evaluation check without Meta Graph API calls.",
          );
        }

        const allReelsById = new Map<string, ReelRecord>();
        const activeReelsMap = new Map<string, ReelRecord>();
        let pausedLiveCount = 0;
        for (const r of store.reels) {
          const cleanId = r.mediaId.trim();
          allReelsById.set(cleanId, r);
          if (!isAutoSyncPlaceholder(cleanId)) {
            if (r.active && r.correctOption) {
              activeReelsMap.set(cleanId, r);
            } else if (r.source !== "SEED" && !isDemoSeedMediaId(cleanId)) {
              pausedLiveCount++;
            }
          }
        }
        const sortedLiveIds = sortReelIdsNewestFirst(Array.from(activeReelsMap.keys()));
        runRecord.liveReels = sortedLiveIds.length;

        const { reelsToProbe, nextCursor } = selectReelsToProbe(
          sortedLiveIds,
          forceDeepScan ? 0 : store.settings.maxDeltaProbePerCycle,
          store.settings.alwaysProbeNewest,
          store.meta.olderReelsScanCursor,
        );
        store.meta.olderReelsScanCursor = nextCursor;

        const processedIds = new Set<string>();
        const loggedCountByMedia = new Map<string, number>();
        for (const c of store.processedComments) {
          if (getCommentPlatform(c) !== "FACEBOOK") continue;
          const cid = String(c.commentId || "").trim();
          if (cid) processedIds.add(cid);
          const mid = String(c.mediaId || "").trim();
          if (mid) loggedCountByMedia.set(mid, (loggedCountByMedia.get(mid) || 0) + 1);
        }

        const guardMs = Math.max(1, store.settings.executionTimeGuardMinutes) * 60 * 1000;
        const probeBatchSize = Math.min(Math.max(1, store.settings.deltaProbeBatchSize), 50);

        setPhase("DELTA_PROBE");
        const changedReelIds: string[] = [];
        const pendingFingerprints: Record<string, string> = {};
        const missingOnMeta: string[] = [];

        if (isLive) {
          for (let i = 0; i < reelsToProbe.length; i += probeBatchSize) {
            if (fbCtx.throttled || Date.now() - startMs > guardMs * 0.4) {
              addLog("warn", "DELTA_PROBE", "Delta probe stopped early by throttle or time guard.");
              break;
            }
            const chunk = reelsToProbe.slice(i, i + probeBatchSize);
            const { results: probeResults, missingObjectIds } = await probeReelsDeltaBatch(fbCtx, chunk);
            for (const missingId of missingObjectIds) {
              const reel = allReelsById.get(missingId);
              if (reel && (reel.source === "SEED" || isDemoSeedMediaId(missingId))) {
                reel.active = false;
                reel.pauseReason = "Sample demo Reel (skipped in LIVE mode)";
              } else {
                missingOnMeta.push(missingId);
              }
            }
            for (const mediaId of chunk) {
              const info = probeResults[mediaId];
              if (!info) continue;
              runRecord.probedCount++;

              const stateKey = getMediaSuffix(mediaId);
              const latestCid = info.latestCommentId || "";
              const latestSuffix = latestCid ? getMediaSuffix(latestCid) : "";
              const streamLatestCid = info.streamLatestCommentId || "";
              const streamLatestSuffix = streamLatestCid ? getMediaSuffix(streamLatestCid) : "";

              const topRecentIds = (info.latestCommentIds || (latestCid ? [latestCid] : [])).map((cid) => ({
                suffix: getMediaSuffix(cid),
                seen: processedIds.has(cid),
              }));
              const streamRecentIds =
                info.streamTotalCount !== undefined
                  ? buildStreamRecentTopLevelChecks(
                      info.streamLatestCommentEntries,
                      fbEnv.pageId,
                      processedIds,
                    )
                  : undefined;

              const decision = shouldProbeTriggerFullFetch({
                prevFp: store.deltaState[stateKey],
                topCount: info.totalCount,
                topLatestSuffix: latestSuffix,
                topLatestSeen: Boolean(latestCid && processedIds.has(latestCid)),
                topRecentIds,
                streamCount: info.streamTotalCount,
                streamLatestSuffix: info.streamTotalCount !== undefined ? streamLatestSuffix : undefined,
                streamLatestSeen: streamLatestCid ? processedIds.has(streamLatestCid) : undefined,
                streamRecentIds,
                loggedCountForMedia: loggedCountByMedia.get(mediaId) || 0,
              });

              if (forceDeepScan || decision.needsFullFetch) {
                changedReelIds.push(mediaId);
                pendingFingerprints[mediaId] = decision.newFp;
              } else {
                store.deltaState[stateKey] = decision.newFp;
              }
            }
            if (i + probeBatchSize < reelsToProbe.length && !fbCtx.throttled) {
              await sleep(store.settings.requestDelayMs);
            }
          }
          if (missingOnMeta.length > 0) {
            addLog(
              "warn",
              "DELTA_PROBE",
              `Unavailable/deleted Reel(s) on Facebook (${missingOnMeta.length}): ${missingOnMeta.slice(0, 5).join(", ")}${missingOnMeta.length > 5 ? "…" : ""}`,
            );
          }
          runRecord.changedCount = changedReelIds.length;
          addLog(
            pausedLiveCount > 0 || missingOnMeta.length > 0 ? "warn" : "info",
            "DELTA_PROBE",
            `Probed ${runRecord.probedCount}/${reelsToProbe.length} active Facebook Reels -> ${changedReelIds.length} Reel(s) show new activity.${pausedLiveCount > 0 ? ` (${pausedLiveCount} paused/inactive live Reel(s) skipped)` : ""}`,
          );
        } else {
          runRecord.probedCount = reelsToProbe.length;
          addLog(
            "info",
            "DELTA_PROBE",
            `Dry-run check scanned ${reelsToProbe.length} active local Reels (no Meta requests issued).`,
          );
        }

        if (isLive && changedReelIds.length > 0) {
          setPhase("SCRAPE");
          let scrapeFailedCount = 0;
          let autoLoggedReplied = 0;
          let autoLoggedAdmin = 0;
          for (let i = 0; i < changedReelIds.length; i += 50) {
            if (fbCtx.throttled || Date.now() - startMs > guardMs * 0.6) {
              addLog("warn", "SCRAPE", "Scrape phase stopped early by throttle or time guard.");
              break;
            }
            const batchIds = changedReelIds.slice(i, i + 50);
            const { byMedia, autoLogged, succeededMediaIds, failedMediaIds } = await fetchNewTopLevelCommentsBatch(
              fbCtx,
              batchIds,
              processedIds,
              store.settings.dualFilterEnabled,
              {
                forceDeepScan,
                loggedCountByMedia,
              },
            );
            scrapeFailedCount += failedMediaIds.size;

            const nowIso = new Date().toISOString();
            for (const item of autoLogged) {
              store.processedComments.unshift({
                commentId: item.commentId,
                mediaId: item.mediaId,
                userName: item.userName,
                userComment: item.userComment,
                verdict: item.verdict,
                platform: "FACEBOOK",
                timestamp: normalizeCommentTimestamp(item.created_time, nowIso),
              });
              if (item.verdict === "ALREADY_REPLIED") autoLoggedReplied++;
              else if (item.verdict === "SKIPPED_ADMIN") autoLoggedAdmin++;
            }

            for (const mediaId of batchIds) {
              const newComments = byMedia[mediaId] || [];
              for (const c of newComments) {
                const cid = String(c.id || "").trim();
                if (!cid || processedIds.has(cid)) continue;
                processedIds.add(cid);
                store.processedComments.unshift({
                  commentId: cid,
                  mediaId,
                  platform: "FACEBOOK",
                  userName: c.from?.name || "Follower",
                  userComment: String(c.message || "").trim(),
                  verdict: "PENDING",
                  timestamp: normalizeCommentTimestamp(c.created_time, nowIso),
                });
                runRecord.newlyQueued++;
              }
              if (
                !fbCtx.throttled &&
                succeededMediaIds.has(mediaId.trim()) &&
                pendingFingerprints[mediaId] !== undefined
              ) {
                store.deltaState[getMediaSuffix(mediaId)] = pendingFingerprints[mediaId];
              }
            }
          }
          addLog(
            scrapeFailedCount > 0 ? "warn" : "info",
            "SCRAPE",
            buildScrapeSummaryMessage({
              newlyQueued: runRecord.newlyQueued,
              autoLoggedReplied,
              autoLoggedAdmin,
              failedCount: scrapeFailedCount,
            }),
          );
          saveStore(store);
        } else if (isLive) {
          addLog("info", "SCRAPE", "No Facebook Reels showed new comment activity; scrape skipped.");
        }

        setPhase("REPLY");
        const pendingItems = store.processedComments.filter(
          (c) => getCommentPlatform(c) === "FACEBOOK" && String(c.verdict || "").trim().toUpperCase() === "PENDING",
        );
        const chunkSize = Math.min(Math.max(1, store.settings.replyChunkSize), 25);

        if (!isLive && pendingItems.length > 0) {
          addLog(
            "info",
            "REPLY",
            `Found ${pendingItems.length} PENDING Facebook comment(s). Previewing verdicts without sending.`,
          );
        } else if (isLive && pendingItems.length > 0) {
          for (let cStart = 0; cStart < pendingItems.length; cStart += chunkSize) {
            if (fbCtx.throttled || Date.now() - startMs > guardMs) {
              addLog("warn", "REPLY", "Reply loop paused by throttle or time guard; remaining PENDING items carry over.");
              break;
            }
            const chunk = pendingItems.slice(cStart, cStart + chunkSize);
            const evaluated = chunk.map((comment, idx) => {
              const reel = activeReelsMap.get(String(comment.mediaId || "").trim());
              if (!reel) return { idx, comment, reel: null, det: "IGNORE" as const };
              return {
                idx,
                comment,
                reel,
                det: evaluateUserComment(
                  comment.userComment,
                  reel.correctOption,
                  reel.correctKeywords,
                  reel.wrongKeywords,
                ),
              };
            });

            const aiTargets = !runRecord.geminiExhausted
              ? evaluated
                  .filter((e) => e.reel && e.comment.userComment)
                  .map((e) => ({
                    idx: e.idx,
                    reel: e.reel!,
                    userComment: e.comment.userComment,
                    deterministicVerdict: e.det,
                  }))
              : [];

            const aiRes =
              aiTargets.length > 0
                ? await generateHumanRepliesBatchWithGemini(
                    aiTargets,
                    store.settings.geminiModels,
                    (lvl, msg) => addLog(lvl, "REPLY", msg),
                  )
                : { results: {}, quotaExhausted: false, modelUsed: null };
            if (aiRes.quotaExhausted) runRecord.geminiExhausted = true;

            const readyToSend: Array<{
              comment: (typeof pendingItems)[number];
              verdict: "CORRECT" | "WRONG";
              source: "AI" | "SHEET";
              fullReplyText: string;
            }> = [];

            let deferredByAi = 0;
            for (const entry of evaluated) {
              if (!entry.reel) {
                const rawMedia = allReelsById.get(String(entry.comment.mediaId || "").trim());
                entry.comment.verdict = "INACTIVE_REEL";
                entry.comment.timestamp = new Date().toISOString();
                addLog(
                  "warn",
                  "REPLY",
                  rawMedia
                    ? `Comment ${entry.comment.commentId} marked INACTIVE_REEL (Reel ${rawMedia.mediaId}: ${rawMedia.pauseReason || (isAutoSyncPlaceholder(rawMedia.mediaId) ? "AUTO_SYNC placeholder" : "paused")}).`
                    : `Comment ${entry.comment.commentId} marked INACTIVE_REEL (Media ID ${entry.comment.mediaId} not found in catalog).`,
                );
                continue;
              }
              const resolved = resolveVerifiedReply({
                deterministicVerdict: entry.det,
                correctOption: entry.reel.correctOption,
                correctReplies: entry.reel.correctReplies,
                wrongReplies: entry.reel.wrongReplies,
                aiResult: aiRes.results[entry.idx] || null,
              });
              const verdict = resolved.verdict;
              const replyText = resolved.replyText;
              const source = resolved.source;
              if (resolved.rejectedAiReason) {
                addLog(
                  "warn",
                  "REPLY",
                  `Used table reply for ${entry.comment.commentId} (${resolved.rejectedAiReason}).`,
                );
              }
              const ai = aiRes.results[entry.idx];

              if (verdict === "IGNORE" || !replyText) {
                if (!ai && entry.comment.userComment) {
                  deferredByAi++;
                  continue;
                }
                entry.comment.verdict = "IGNORED";
                entry.comment.timestamp = new Date().toISOString();
                runRecord.ignoredCount++;
                continue;
              }

              const tag =
                entry.comment.userName && entry.comment.userName !== "Follower"
                  ? `@${entry.comment.userName} `
                  : "";
              readyToSend.push({
                comment: entry.comment,
                verdict,
                source,
                fullReplyText: `${tag}${replyText}`,
              });
            }

            if (deferredByAi > 0) {
              addLog(
                "warn",
                "REPLY",
                `${deferredByAi} comment(s) kept PENDING because Gemini returned no response (will retry next cycle).`,
              );
            }

            if (readyToSend.length > 0) {
              const statuses = await replyAndLikeBatch(
                fbCtx,
                readyToSend.map((r) => ({
                  commentId: r.comment.commentId,
                  fullReplyText: r.fullReplyText,
                })),
              );
              const nowIso = new Date().toISOString();
              let retriedCount = 0;
              for (let j = 0; j < readyToSend.length; j++) {
                const r = readyToSend[j];
                if (statuses[j] === "OK") {
                  r.comment.verdict = `${r.verdict} (${r.source})`;
                  r.comment.replyText = r.fullReplyText;
                  if (!r.comment.timestamp) r.comment.timestamp = nowIso;
                  runRecord.answeredAndLiked++;
                } else if (statuses[j] === "PERMANENT_ERROR") {
                  r.comment.verdict = "REPLY_ERROR";
                  if (!r.comment.timestamp) r.comment.timestamp = nowIso;
                } else {
                  retriedCount++;
                }
              }
              if (retriedCount > 0) {
                addLog(
                  "warn",
                  "REPLY",
                  `${retriedCount} comment(s) returned transient Meta error and stayed PENDING for retry.`,
                );
              }
            }

            saveStore(store);

            if (cStart + chunkSize < pendingItems.length && !fbCtx.throttled) {
              await sleep(Math.max(store.settings.requestDelayMs, 600));
            }
          }
          const remainingPending = store.processedComments.filter(
            (c) => getCommentPlatform(c) === "FACEBOOK" && String(c.verdict || "").trim().toUpperCase() === "PENDING",
          ).length;
          addLog(
            remainingPending > 0 ? "warn" : "info",
            "REPLY",
            `Answered & liked ${runRecord.answeredAndLiked} comment(s); ignored ${runRecord.ignoredCount}; ${remainingPending} still PENDING.`,
          );
        } else if (isLive) {
          addLog("info", "REPLY", "No PENDING Facebook comments in queue.");
        }

        const lastViewsMs = store.meta.lastViewsSyncAt ? Date.parse(store.meta.lastViewsSyncAt) : 0;
        if (
          isLive &&
          !fbCtx.throttled &&
          reelsToProbe.length > 0 &&
          Date.now() - lastViewsMs >= store.settings.viewsSyncIntervalMinutes * 60 * 1000
        ) {
          setPhase("VIEWS");
          const { viewsByMedia } = await fetchTotalViewsByMedia(fbCtx, reelsToProbe);
          let vUpdated = 0;
          for (const reel of store.reels) {
            if (viewsByMedia[reel.mediaId] !== undefined) {
              reel.views = viewsByMedia[reel.mediaId];
              vUpdated++;
            }
          }
          runRecord.viewsUpdated = vUpdated;
          if (vUpdated > 0) store.meta.lastViewsSyncAt = new Date().toISOString();
          addLog("info", "VIEWS", `Auto-refreshed views for ${vUpdated}/${reelsToProbe.length} active Reel(s).`);
          saveStore(store);
        } else if (isLive) {
          addLog("info", "VIEWS", "Views sync skipped (interval not elapsed yet).");
        }

        runRecord.status = fbCtx.throttled ? "PARTIAL" : "COMPLETED";
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      runRecord.status = "FAILED";
      runRecord.errorMessage = msg;
      addLog("error", (this.currentPhase as RunLogEntry["phase"]) || "INIT", `Cycle failed: ${msg}`);
    } finally {
      this.finishCycle("FACEBOOK", runRecord, store, startMs, fbCtx.throttled, addLog);
    }

    return { started: true, run: runRecord };
  }

  private async runInstagramCycle(
    trigger: "SCHEDULED" | "MANUAL" | "VIEWS_SYNC",
    presetRunId?: string,
  ): Promise<{ started: boolean; run?: AutomationRunRecord; reason?: string }> {
    const store = loadStore();
    const igEnv = getEnvInstagramConfig(store.settings.graphApiVersion);
    const isLive = igEnv.isConfigured;

    if (this.igTimer) {
      clearTimeout(this.igTimer);
      this.igTimer = null;
    }

    this.isRunning = true;
    const forceDeepScan = this.forceDeepScanNextIg;
    this.forceDeepScanNextIg = false;
    const startMs = Date.now();
    const runId = presetRunId || `run_ig_${startMs}_${Math.random().toString(36).slice(2, 6)}`;
    this.currentRunId = runId;
    this.currentPhase = "INIT";
    this.currentPlatform = "INSTAGRAM";

    const runRecord: AutomationRunRecord = {
      id: runId,
      platform: "INSTAGRAM",
      trigger,
      mode: isLive ? "LIVE" : "DRY_RUN",
      status: "RUNNING",
      startedAt: new Date(startMs).toISOString(),
      finishedAt: null,
      durationMs: 0,
      liveReels: 0,
      probedCount: 0,
      changedCount: 0,
      newlyQueued: 0,
      answeredAndLiked: 0,
      ignoredCount: 0,
      viewsUpdated: 0,
      throttled: false,
      geminiExhausted: false,
      errorMessage: null,
      logs: [],
    };

    const addLog = (level: "info" | "warn" | "error", phase: RunLogEntry["phase"], message: string) => {
      runRecord.logs.push({
        timestamp: new Date().toISOString(),
        level,
        phase,
        message,
      });
    };

    const setPhase = (phase: RunLogEntry["phase"]) => {
      this.currentPhase = phase;
      saveStore(store);
    };

    store.meta.igLastRunAt = runRecord.startedAt;
    store.runs.unshift(runRecord);
    if (store.runs.length > 50) store.runs = store.runs.slice(0, 50);
    saveStore(store);

    const igCtx: IgContext = {
      config: {
        accessToken: igEnv.accessToken,
        igUserId: igEnv.igUserId,
        igUsername: igEnv.igUsername,
        pageId: igEnv.pageId,
        graphApiVersion: igEnv.graphApiVersion,
        requestDelayMs: store.settings.requestDelayMs,
      },
      throttled: false,
      onLog: (level, msg) => addLog(level, (this.currentPhase as RunLogEntry["phase"]) || "INIT", msg),
    };

    try {
      addLog(
        "info",
        "INIT",
        `Starting Instagram ${trigger.toLowerCase()} cycle (${runRecord.mode} mode · schedule: every ${store.settings.igIntervalMinutes} min at +${store.settings.igOffsetMinutes}m offset).`,
      );

      setPhase("CLEANUP");
      const cleanupStats = cleanDuplicateData(store, false);
      addLog(
        "info",
        "CLEANUP",
        `Catalog hygiene check complete: ${cleanupStats.removedDuplicateReels} duplicate Reel(s) merged, ${cleanupStats.reactivatedReels} ready Reel(s) reactivated, ${cleanupStats.removedCommentDuplicates} duplicate comment log(s) cleaned.`,
      );
      saveStore(store);

      if (isLive) {
        setPhase("SYNC");
        const account = await resolveInstagramAccount(igCtx);
        if (!account) {
          throw new Error(
            "Could not resolve Instagram Business Account ID. Configure IG_BUSINESS_ACCOUNT_ID or ensure IG_ACCESS_TOKEN has instagram_basic permission.",
          );
        }
        igCtx.config.igUserId = account.id;
        igCtx.config.igUsername = account.username || igCtx.config.igUsername;

        const byIgId = new Map<string, ReelRecord>();
        for (const r of store.reels) {
          if (isDemoSeedMediaId(r.mediaId)) continue;
          const existingIg = r.igMediaId?.trim();
          if (existingIg) {
            byIgId.set(existingIg, r);
          }
        }

        const knownIgIds = new Set(byIgId.keys());
        const syncStrategy = getInstagramSyncStrategy({
          igInitialSyncCompleted: store.meta.igInitialSyncCompleted,
          knownIgLinkedCount: knownIgIds.size,
          forceDeepScan,
        });

        const igMediaList = await fetchAllInstagramMedia(igCtx, syncStrategy.maxPages, {
          knownIgIds,
          stopWhenKnown: syncStrategy.stopWhenKnown,
          pageSize: syncStrategy.pageSize,
        });

        const { liveUnlinked, placeholderUnlinked } = selectInstagramSyncCandidates(store.reels, {
          includeOldArchive: syncStrategy.includeOldArchiveCandidates,
        });

        const matchedCatalogMediaIds = new Set<string>();
        let linkedCount = 0;
        let skippedKnown = 0;
        let unmatchedMedia = 0;

        for (const item of igMediaList) {
          const igId = String(item.id || "").trim();
          if (!igId) continue;

          const already = byIgId.get(igId);
          if (already) {
            if (!already.igPermalink && item.permalink) already.igPermalink = item.permalink;
            skippedKnown++;
            continue;
          }

          const caption = String(item.caption || "").trim();
          if (!caption) {
            unmatchedMedia++;
            continue;
          }

          // Match strictly by description, preferring live Facebook-matched Reels first
          const liveMatch = matchCatalogReelToCaption(caption, liveUnlinked, matchedCatalogMediaIds, {
            descriptionOnly: true,
          });
          const match =
            liveMatch && liveMatch.score >= 70
              ? liveMatch
              : matchCatalogReelToCaption(caption, placeholderUnlinked, matchedCatalogMediaIds, {
                  descriptionOnly: true,
                });

          if (match && match.score >= 70 && !match.reel.igMediaId?.trim()) {
            matchedCatalogMediaIds.add(match.reel.mediaId);
            match.reel.igMediaId = igId;
            match.reel.igPermalink = item.permalink || undefined;
            match.reel.igMatchedScore = match.score;
            match.reel.igUpdatedAt = new Date().toISOString();
            byIgId.set(igId, match.reel);
            linkedCount++;
          } else {
            unmatchedMedia++;
          }
        }

        if (syncStrategy.isFullSync && !igCtx.throttled) {
          store.meta.igInitialSyncCompleted = true;
        }

        addLog(
          "info",
          "SYNC",
          syncStrategy.isFullSync
            ? `Initial full Instagram sync @${igCtx.config.igUsername || account.id}: scraped ${igMediaList.length} IG post(s), linked ${linkedCount} new IG Reel(s) by description (${byIgId.size} total IG-linked Reels${unmatchedMedia > 0 ? `, ${unmatchedMedia} unmatched` : ""}).`
            : `Incremental Instagram sync @${igCtx.config.igUsername || account.id}: checked ${igMediaList.length} recent post(s) (${skippedKnown} already linked), linked ${linkedCount} newly live IG Reel(s) by description (${byIgId.size} total IG-linked Reels${unmatchedMedia > 0 ? `, ${unmatchedMedia} unmatched` : ""}).`,
        );
        saveStore(store);
      } else {
        addLog(
          "warn",
          "SYNC",
          "Instagram credentials not set on server (IG_ACCESS_TOKEN). Running dry-run check only.",
        );
      }

      if (trigger === "VIEWS_SYNC") {
        setPhase("VIEWS");
        const igIds = Array.from(
          new Set(store.reels.map((r) => r.igMediaId?.trim()).filter((id): id is string => Boolean(id))),
        );
        runRecord.liveReels = igIds.length;
        if (isLive && igIds.length > 0) {
          const viewsMap = await fetchInstagramViewsBatch(igCtx, igIds);
          let vUpdated = 0;
          for (const reel of store.reels) {
            const igId = reel.igMediaId?.trim();
            if (igId && viewsMap[igId] !== undefined) {
              reel.igViews = viewsMap[igId];
              vUpdated++;
            }
          }
          runRecord.probedCount = igIds.length;
          runRecord.viewsUpdated = vUpdated;
          store.meta.igLastViewsSyncAt = new Date().toISOString();
          addLog("info", "VIEWS", `Updated Instagram insights for ${vUpdated}/${igIds.length} IG Reel(s).`);
        }
        runRecord.status = igCtx.throttled ? "PARTIAL" : "COMPLETED";
      } else {
        const activeByIgId = new Map<string, ReelRecord>();
        let pausedIgCount = 0;
        for (const r of store.reels) {
          const igId = String(r.igMediaId || "").trim();
          if (!igId) continue;
          if (r.active && r.correctOption) {
            activeByIgId.set(igId, r);
          } else {
            pausedIgCount++;
          }
        }

        const sortedIgIds = sortReelIdsNewestFirst(Array.from(activeByIgId.keys()));
        runRecord.liveReels = sortedIgIds.length;

        const { reelsToProbe, nextCursor } = selectReelsToProbe(
          sortedIgIds,
          forceDeepScan ? 0 : store.settings.maxDeltaProbePerCycle,
          store.settings.alwaysProbeNewest,
          store.meta.igOlderReelsScanCursor || 0,
        );
        store.meta.igOlderReelsScanCursor = nextCursor;

        const processedIds = new Set<string>();
        const loggedCountByMedia = new Map<string, number>();
        for (const c of store.processedComments) {
          if (getCommentPlatform(c) !== "INSTAGRAM") continue;
          const cid = String(c.commentId || "").trim();
          if (cid) processedIds.add(cid);
          const mid = String(c.mediaId || "").trim();
          if (mid) loggedCountByMedia.set(mid, (loggedCountByMedia.get(mid) || 0) + 1);
        }

        const guardMs = Math.max(1, store.settings.executionTimeGuardMinutes) * 60 * 1000;
        const probeBatchSize = Math.min(Math.max(1, store.settings.deltaProbeBatchSize), 50);

        setPhase("DELTA_PROBE");
        const changedIgIds: string[] = [];
        const pendingFingerprints: Record<string, string> = {};

        if (isLive && reelsToProbe.length > 0) {
          for (let i = 0; i < reelsToProbe.length; i += probeBatchSize) {
            if (igCtx.throttled || Date.now() - startMs > guardMs * 0.4) {
              addLog("warn", "DELTA_PROBE", "IG Delta probe stopped early by throttle or time guard.");
              break;
            }
            const chunk = reelsToProbe.slice(i, i + probeBatchSize);
            const { results: probeResults, missingObjectIds } = await probeInstagramDeltaBatch(igCtx, chunk);
            if (missingObjectIds.length > 0) {
              addLog(
                "warn",
                "DELTA_PROBE",
                `Unavailable IG media IDs (${missingObjectIds.length}): ${missingObjectIds.slice(0, 4).join(", ")}`,
              );
            }
            for (const igId of chunk) {
              const info = probeResults[igId];
              if (!info) continue;
              runRecord.probedCount++;

              const stateKey = getIgDeltaStateKey(igId);
              const latestCid = info.latestCommentId || "";
              const topRecentIds = (info.latestCommentIds || (latestCid ? [latestCid] : [])).map((cid) => ({
                suffix: getMediaSuffix(cid),
                seen: processedIds.has(cid),
              }));

              const decision = shouldProbeTriggerFullFetch({
                prevFp: store.deltaState[stateKey],
                topCount: info.totalCount,
                topLatestSuffix: latestCid ? getMediaSuffix(latestCid) : "",
                topLatestSeen: Boolean(latestCid && processedIds.has(latestCid)),
                topRecentIds,
                loggedCountForMedia: loggedCountByMedia.get(igId) || 0,
              });

              if (forceDeepScan || decision.needsFullFetch) {
                changedIgIds.push(igId);
                pendingFingerprints[igId] = decision.newFp;
              } else {
                store.deltaState[stateKey] = decision.newFp;
              }
            }
            if (i + probeBatchSize < reelsToProbe.length && !igCtx.throttled) {
              await sleep(store.settings.requestDelayMs);
            }
          }
          runRecord.changedCount = changedIgIds.length;
          addLog(
            pausedIgCount > 0 ? "warn" : "info",
            "DELTA_PROBE",
            `Probed ${runRecord.probedCount}/${reelsToProbe.length} IG-linked Reel(s) -> ${changedIgIds.length} show new comment activity.${pausedIgCount > 0 ? ` (${pausedIgCount} paused skipped)` : ""}`,
          );
        } else {
          runRecord.probedCount = reelsToProbe.length;
          addLog(
            "info",
            "DELTA_PROBE",
            isLive
              ? "No IG-linked active Reels available to probe yet."
              : `Dry-run check scanned ${reelsToProbe.length} IG-linked local Reels.`,
          );
        }

        if (isLive && changedIgIds.length > 0) {
          setPhase("SCRAPE");
          let scrapeFailedCount = 0;
          let autoLoggedReplied = 0;
          let autoLoggedAdmin = 0;

          for (let i = 0; i < changedIgIds.length; i += 50) {
            if (igCtx.throttled || Date.now() - startMs > guardMs * 0.6) {
              addLog("warn", "SCRAPE", "IG scrape stopped early by throttle or time guard.");
              break;
            }
            const batchIds = changedIgIds.slice(i, i + 50);
            const { byMedia, autoLogged, succeededMediaIds, failedMediaIds } =
              await fetchNewInstagramCommentsBatch(igCtx, batchIds, processedIds, {
                forceDeepScan,
                loggedCountByMedia,
              });
            scrapeFailedCount += failedMediaIds.size;

            const nowIso = new Date().toISOString();
            for (const item of autoLogged) {
              store.processedComments.unshift({
                commentId: item.commentId,
                mediaId: item.mediaId,
                userName: item.userName,
                userComment: item.userComment,
                verdict: item.verdict,
                platform: "INSTAGRAM",
                timestamp: normalizeCommentTimestamp(item.timestamp, nowIso),
              });
              if (item.verdict === "ALREADY_REPLIED") autoLoggedReplied++;
              else if (item.verdict === "SKIPPED_ADMIN") autoLoggedAdmin++;
            }

            for (const igId of batchIds) {
              const newComments = byMedia[igId] || [];
              for (const c of newComments) {
                const cid = String(c.id || "").trim();
                if (!cid || processedIds.has(cid)) continue;
                processedIds.add(cid);
                store.processedComments.unshift({
                  commentId: cid,
                  mediaId: igId,
                  platform: "INSTAGRAM",
                  userName: c.username || c.from?.username || "Follower",
                  userComment: String(c.text || "").trim(),
                  verdict: "PENDING",
                  timestamp: normalizeCommentTimestamp(c.timestamp, nowIso),
                });
                runRecord.newlyQueued++;
              }
              if (
                !igCtx.throttled &&
                succeededMediaIds.has(igId.trim()) &&
                pendingFingerprints[igId] !== undefined
              ) {
                store.deltaState[getIgDeltaStateKey(igId)] = pendingFingerprints[igId];
              }
            }
          }

          addLog(
            scrapeFailedCount > 0 ? "warn" : "info",
            "SCRAPE",
            buildScrapeSummaryMessage({
              newlyQueued: runRecord.newlyQueued,
              autoLoggedReplied,
              autoLoggedAdmin,
              failedCount: scrapeFailedCount,
            }),
          );
          saveStore(store);
        } else if (isLive) {
          addLog("info", "SCRAPE", "No Instagram Reels showed new comment activity; scrape skipped.");
        }

        setPhase("REPLY");
        const pendingIgItems = store.processedComments.filter(
          (c) =>
            getCommentPlatform(c) === "INSTAGRAM" &&
            String(c.verdict || "").trim().toUpperCase() === "PENDING",
        );
        const chunkSize = Math.min(Math.max(1, store.settings.replyChunkSize), 25);

        if (!isLive && pendingIgItems.length > 0) {
          addLog(
            "info",
            "REPLY",
            `Found ${pendingIgItems.length} PENDING Instagram comment(s). Configure IG_ACCESS_TOKEN for live replies.`,
          );
        } else if (isLive && pendingIgItems.length > 0) {
          for (let cStart = 0; cStart < pendingIgItems.length; cStart += chunkSize) {
            if (igCtx.throttled || Date.now() - startMs > guardMs) {
              addLog("warn", "REPLY", "IG reply loop paused by throttle or time guard.");
              break;
            }
            const chunk = pendingIgItems.slice(cStart, cStart + chunkSize);
            const evaluated = chunk.map((comment, idx) => {
              const reel = activeByIgId.get(String(comment.mediaId || "").trim());
              if (!reel) return { idx, comment, reel: null, det: "IGNORE" as const };
              return {
                idx,
                comment,
                reel,
                det: evaluateUserComment(
                  comment.userComment,
                  reel.correctOption,
                  reel.correctKeywords,
                  reel.wrongKeywords,
                ),
              };
            });

            const aiTargets = !runRecord.geminiExhausted
              ? evaluated
                  .filter((e) => e.reel && e.comment.userComment)
                  .map((e) => ({
                    idx: e.idx,
                    reel: e.reel!,
                    userComment: e.comment.userComment,
                    deterministicVerdict: e.det,
                  }))
              : [];

            const aiRes =
              aiTargets.length > 0
                ? await generateHumanRepliesBatchWithGemini(
                    aiTargets,
                    store.settings.geminiModels,
                    (lvl, msg) => addLog(lvl, "REPLY", msg),
                  )
                : { results: {}, quotaExhausted: false, modelUsed: null };
            if (aiRes.quotaExhausted) runRecord.geminiExhausted = true;

            const readyToSend: Array<{
              comment: (typeof pendingIgItems)[number];
              verdict: "CORRECT" | "WRONG";
              source: "AI" | "SHEET";
              fullReplyText: string;
            }> = [];

            let deferredByAi = 0;
            for (const entry of evaluated) {
              if (!entry.reel) {
                entry.comment.verdict = "INACTIVE_REEL";
                entry.comment.timestamp = new Date().toISOString();
                continue;
              }
              const resolved = resolveVerifiedReply({
                deterministicVerdict: entry.det,
                correctOption: entry.reel.correctOption,
                correctReplies: entry.reel.correctReplies,
                wrongReplies: entry.reel.wrongReplies,
                aiResult: aiRes.results[entry.idx] || null,
              });
              const verdict = resolved.verdict;
              const replyText = resolved.replyText;
              const source = resolved.source;
              if (resolved.rejectedAiReason) {
                addLog("warn", "REPLY", `Used table reply for IG ${entry.comment.commentId} (${resolved.rejectedAiReason}).`);
              }
              const ai = aiRes.results[entry.idx];
              if (verdict === "IGNORE" || !replyText) {
                if (!ai && entry.comment.userComment) {
                  deferredByAi++;
                  continue;
                }
                entry.comment.verdict = "IGNORED";
                entry.comment.timestamp = new Date().toISOString();
                runRecord.ignoredCount++;
                continue;
              }

              const handle = entry.comment.userName?.replace(/^@/, "").trim();
              const tag = handle && handle !== "Follower" ? `@${handle} ` : "";
              readyToSend.push({
                comment: entry.comment,
                verdict,
                source,
                fullReplyText: `${tag}${replyText}`,
              });
            }

            if (deferredByAi > 0) {
              addLog("warn", "REPLY", `${deferredByAi} IG comment(s) kept PENDING because Gemini returned no response.`);
            }

            if (readyToSend.length > 0) {
              const statuses = await replyToInstagramCommentsBatch(
                igCtx,
                readyToSend.map((r) => ({
                  commentId: r.comment.commentId,
                  fullReplyText: r.fullReplyText,
                })),
              );
              const nowIso = new Date().toISOString();
              for (let j = 0; j < readyToSend.length; j++) {
                const r = readyToSend[j];
                if (statuses[j] === "OK") {
                  r.comment.verdict = `${r.verdict} (${r.source})`;
                  r.comment.replyText = r.fullReplyText;
                  if (!r.comment.timestamp) r.comment.timestamp = nowIso;
                  runRecord.answeredAndLiked++;
                } else if (statuses[j] === "PERMANENT_ERROR") {
                  r.comment.verdict = "REPLY_ERROR";
                  if (!r.comment.timestamp) r.comment.timestamp = nowIso;
                }
              }
            }

            saveStore(store);
            if (cStart + chunkSize < pendingIgItems.length && !igCtx.throttled) {
              await sleep(Math.max(store.settings.requestDelayMs, 600));
            }
          }

          const remainingPending = store.processedComments.filter(
            (c) =>
              getCommentPlatform(c) === "INSTAGRAM" &&
              String(c.verdict || "").trim().toUpperCase() === "PENDING",
          ).length;
          addLog(
            remainingPending > 0 ? "warn" : "info",
            "REPLY",
            `Replied to ${runRecord.answeredAndLiked} IG comment(s); ignored ${runRecord.ignoredCount}; ${remainingPending} still PENDING.`,
          );
        } else if (isLive) {
          addLog("info", "REPLY", "No PENDING Instagram comments in queue.");
        }

        const lastIgViewsMs = store.meta.igLastViewsSyncAt ? Date.parse(store.meta.igLastViewsSyncAt) : 0;
        if (
          isLive &&
          !igCtx.throttled &&
          reelsToProbe.length > 0 &&
          Date.now() - lastIgViewsMs >= store.settings.viewsSyncIntervalMinutes * 60 * 1000
        ) {
          setPhase("VIEWS");
          const viewsMap = await fetchInstagramViewsBatch(igCtx, reelsToProbe);
          let vUpdated = 0;
          for (const reel of store.reels) {
            const igId = reel.igMediaId?.trim();
            if (igId && viewsMap[igId] !== undefined) {
              reel.igViews = viewsMap[igId];
              vUpdated++;
            }
          }
          runRecord.viewsUpdated = vUpdated;
          if (vUpdated > 0) store.meta.igLastViewsSyncAt = new Date().toISOString();
          addLog("info", "VIEWS", `Auto-refreshed Instagram views/reach for ${vUpdated}/${reelsToProbe.length} recent IG Reel(s).`);
          saveStore(store);
        } else if (isLive) {
          addLog("info", "VIEWS", "IG views sync skipped (interval not elapsed yet).");
        }

        runRecord.status = igCtx.throttled ? "PARTIAL" : "COMPLETED";
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      runRecord.status = "FAILED";
      runRecord.errorMessage = msg;
      addLog("error", (this.currentPhase as RunLogEntry["phase"]) || "INIT", `Instagram cycle failed: ${msg}`);
    } finally {
      this.finishCycle("INSTAGRAM", runRecord, store, startMs, igCtx.throttled, addLog);
    }

    return { started: true, run: runRecord };
  }

  private finishCycle(
    platform: PlatformType,
    runRecord: AutomationRunRecord,
    store: ReturnType<typeof loadStore>,
    startMs: number,
    throttled: boolean,
    addLog: (level: "info" | "warn" | "error", phase: RunLogEntry["phase"], message: string) => void,
  ): void {
    const isIg = platform === "INSTAGRAM";
    const finishedMs = Date.now();
    runRecord.finishedAt = new Date(finishedMs).toISOString();
    runRecord.durationMs = finishedMs - startMs;
    runRecord.throttled = throttled;

    const enabled = isIg ? store.settings.igAutoRunEnabled : store.settings.autoRunEnabled;
    const interval = isIg ? store.settings.igIntervalMinutes : store.settings.intervalMinutes;
    const offset = isIg ? store.settings.igOffsetMinutes : 0;

    const nextSlotMs = enabled
      ? (() => {
          const candidate = computeNextOffsetRunTimestamp(finishedMs, interval, offset);
          return candidate - Date.now() < 2000
            ? computeNextOffsetRunTimestamp(candidate, interval, offset)
            : candidate;
        })()
      : null;
    const nextSlotLabel = nextSlotMs
      ? new Date(nextSlotMs).toLocaleTimeString("en-GB", {
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        })
      : null;

    addLog(
      "info",
      "DONE",
      `${isIg ? "Instagram" : "Facebook"} cycle finished in ${(runRecord.durationMs / 1000).toFixed(1)}s. ${
        enabled && nextSlotLabel
          ? `Next clock-aligned run at ${nextSlotLabel} (every ${interval} min${offset ? `, +${offset}m offset` : ""}).`
          : "Manual mode active — automatic schedule stopped."
      }`,
    );

    if (isIg) {
      store.meta.igLastRunFinishedAt = runRecord.finishedAt;
    } else {
      store.meta.lastRunFinishedAt = runRecord.finishedAt;
    }
    saveStore(store);

    this.isRunning = false;
    this.currentRunId = null;
    this.currentPhase = null;
    this.currentPlatform = null;

    this.scheduleNextFor(platform, finishedMs, store);

    const queuedNext = this.queuedScheduledPlatforms.shift();
    if (queuedNext) {
      setTimeout(() => {
        void this.runCycle("SCHEDULED", undefined, queuedNext);
      }, 500);
    }
  }

  private isGenericFallbackReel(reel: ReelRecord): boolean {
    if (reel.source !== "FACEBOOK_SYNC") return false;
    return isGenericFallbackTemplates(reel.correctOption, reel.correctReplies);
  }

  private async syncRecentReels(
    fbCtx: FbContext,
    store: ReturnType<typeof loadStore>,
    limitCount: number,
  ): Promise<{ linkedCount: number; addedCount: number; remainingPlaceholders: number }> {
    const existingById = new Map<string, ReelRecord>();
    const pendingPlaceholders: ReelRecord[] = [];

    for (const r of store.reels) {
      if (!isAutoSyncPlaceholder(r.mediaId)) {
        existingById.set(r.mediaId.trim(), r);
      } else {
        pendingPlaceholders.push(r);
      }
    }

    const livePosts = await fetchAllPagePosts(fbCtx, limitCount);
    const matchedPlaceholderIds = new Set<string>();
    let linkedCount = 0;
    let addedCount = 0;

    for (const post of livePosts) {
      const postId = String(post.id || "").trim();
      const rawCaption = buildFacebookPostCaption(post);
      if (!postId || !rawCaption) continue;

      const existing = existingById.get(postId);
      if (existing) {
        if (this.isGenericFallbackReel(existing) && pendingPlaceholders.length > 0) {
          const minScore = existing.active ? 86 : 60;
          const highMatch = matchScheduledReelToCaption(
            rawCaption,
            pendingPlaceholders,
            matchedPlaceholderIds,
          );
          if (highMatch && highMatch.score >= minScore) {
            const oldPlaceholderId = highMatch.reel.mediaId;
            matchedPlaceholderIds.add(oldPlaceholderId);
            existing.title = highMatch.reel.title;
            existing.correctOption = highMatch.reel.correctOption;
            existing.correctReplies = highMatch.reel.correctReplies;
            existing.wrongReplies = highMatch.reel.wrongReplies;
            existing.correctKeywords = highMatch.reel.correctKeywords;
            existing.wrongKeywords = highMatch.reel.wrongKeywords;
            existing.active = highMatch.reel.active;
            existing.manuallyPaused = highMatch.reel.manuallyPaused;
            existing.pauseReason = highMatch.reel.active ? undefined : highMatch.reel.pauseReason;
            existing.updatedAt = new Date().toISOString();
            existing.source = "FACEBOOK_SYNC";
            mergeInstagramLinkFields(existing, highMatch.reel);
            store.reels = store.reels.filter((r) => r !== highMatch.reel);
            linkedCount++;
            fbCtx.onLog(
              "info",
              `Upgraded ${postId} from scheduled ${oldPlaceholderId} (score ${highMatch.score}, ${highMatch.reason}).`,
            );
          }
        }
        continue;
      }

      const match = matchScheduledReelToCaption(
        rawCaption,
        pendingPlaceholders,
        matchedPlaceholderIds,
      );

      if (match) {
        const oldPlaceholderId = match.reel.mediaId;
        matchedPlaceholderIds.add(oldPlaceholderId);
        match.reel.mediaId = postId;
        match.reel.updatedAt = new Date().toISOString();
        match.reel.source = "FACEBOOK_SYNC";
        existingById.set(postId, match.reel);
        linkedCount++;
        fbCtx.onLog(
          "info",
          `Linked ${oldPlaceholderId} → ${postId} (score ${match.score}, ${match.reason}).`,
        );
        continue;
      }

      const cleanSummary = rawCaption.replace(/\s+/g, " ").trim().substring(0, 320);
      const extractedKws = extractKeywordsFromCaption(rawCaption);
      const explicitLetter = extractCaptionDeclaredAnswer(rawCaption);
      const detectedLetter = (explicitLetter || "B") as "A" | "B" | "C" | "D";
      const wrongLetters = ["A", "B", "C", "D"].filter((l) => l !== detectedLetter);

      const newReel: ReelRecord = {
        mediaId: postId,
        title: cleanSummary,
        correctOption: detectedLetter,
        correctReplies: buildCorrectTemplates(detectedLetter),
        wrongReplies: buildWrongTemplates(detectedLetter),
        correctKeywords: [
          ...extractedKws,
          detectedLetter.toLowerCase(),
          letterToNum(detectedLetter),
          `reponse ${detectedLetter.toLowerCase()}`,
          `la ${detectedLetter.toLowerCase()}`,
        ],
        wrongKeywords: wrongLetters.flatMap((l) => [
          l.toLowerCase(),
          letterToNum(l),
          `reponse ${l.toLowerCase()}`,
          `la ${l.toLowerCase()}`,
        ]),
        active: Boolean(explicitLetter),
        manuallyPaused: false,
        pauseReason: explicitLetter ? undefined : "No AUTO_SYNC match or official answer found",
        views: null,
        updatedAt: new Date().toISOString(),
        source: "FACEBOOK_SYNC",
      };
      if (!explicitLetter) {
        fbCtx.onLog(
          "warn",
          `Added new Reel ${postId} as PAUSED because no AUTO_SYNC table match or explicit answer was found (avoids misleading replies).`,
        );
      }
      store.reels.unshift(newReel);
      existingById.set(postId, newReel);
      addedCount++;
    }

    const remainingPlaceholders = store.reels.filter((r) => isAutoSyncPlaceholder(r.mediaId)).length;
    return { linkedCount, addedCount, remainingPlaceholders };
  }

  public async repairErrorCommentMediaIds(): Promise<{
    checked: number;
    repaired: number;
    requeued: number;
    unresolved: number;
    usedLiveLookup: boolean;
    details: Array<{ commentId: string; oldMediaId: string; newMediaId: string | null; status: string }>;
  }> {
    const store = loadStore();
    const fbEnv = getEnvFacebookConfig(store.settings.graphApiVersion);
    const liveReels = store.reels.filter((r) => !isAutoSyncPlaceholder(r.mediaId));
    const liveIds = liveReels.map((r) => r.mediaId.trim());
    const liveSet = new Set(liveIds);
    const igSet = new Set(
      store.reels.map((r) => String(r.igMediaId || "").trim()).filter(Boolean),
    );

    const targets = store.processedComments.filter((c) => {
      if (getCommentPlatform(c) === "INSTAGRAM") {
        const v = String(c.verdict || "").trim().toUpperCase();
        return (v === "REPLY_ERROR" || v === "INACTIVE_REEL") && igSet.has(String(c.mediaId || "").trim());
      }
      const v = String(c.verdict || "").trim().toUpperCase();
      return v === "REPLY_ERROR" || v === "INACTIVE_REEL" || !liveSet.has(String(c.mediaId || "").trim());
    });

    if (targets.length === 0) {
      return {
        checked: 0,
        repaired: 0,
        requeued: 0,
        unresolved: 0,
        usedLiveLookup: fbEnv.isConfigured,
        details: [],
      };
    }

    const fbTargets = targets.filter((t) => getCommentPlatform(t) === "FACEBOOK");
    let fbLookup: Record<string, { objectId: string | null; permalinkUrl: string | null; error?: string }> = {};
    if (fbEnv.isConfigured && fbTargets.length > 0) {
      const fbCtx: FbContext = {
        config: {
          pageId: fbEnv.pageId,
          pageAccessToken: fbEnv.pageAccessToken,
          graphApiVersion: fbEnv.graphApiVersion,
          requestDelayMs: store.settings.requestDelayMs,
        },
        throttled: false,
        onLog: () => {},
      };
      fbLookup = await resolveCommentMediaIdsBatch(
        fbCtx,
        fbTargets.map((t) => t.commentId),
      );
    }

    let repaired = 0;
    let requeued = 0;
    let unresolved = 0;
    const details: Array<{ commentId: string; oldMediaId: string; newMediaId: string | null; status: string }> = [];

    for (const c of targets) {
      if (getCommentPlatform(c) === "INSTAGRAM") {
        c.verdict = "PENDING";
        c.timestamp = new Date().toISOString();
        requeued++;
        details.push({
          commentId: c.commentId,
          oldMediaId: c.mediaId,
          newMediaId: c.mediaId,
          status: "re-queued IG comment for retry",
        });
        continue;
      }

      const oldMediaId = String(c.mediaId || "").trim();
      const v = String(c.verdict || "").trim().toUpperCase();
      const fbInfo = fbLookup[c.commentId];

      let newMediaId: string | null = null;
      let reason = "";

      if (fbInfo?.objectId) {
        const canonicalFromFb = findBestMatchingReelId(fbInfo.objectId, liveIds, fbEnv.pageId);
        newMediaId = canonicalFromFb ? canonicalFromFb.matchedId : fbInfo.objectId;
        reason = "resolved from Facebook comment object";
      } else {
        const catalogMatch = findBestMatchingReelId(oldMediaId, liveIds, fbEnv.pageId);
        if (catalogMatch && catalogMatch.matchedId !== oldMediaId) {
          newMediaId = catalogMatch.matchedId;
          reason = catalogMatch.reason;
        }
      }

      if (newMediaId && newMediaId !== oldMediaId) {
        c.mediaId = newMediaId;
        c.timestamp = new Date().toISOString();
        repaired++;
        if ((v === "REPLY_ERROR" || v === "INACTIVE_REEL") && liveSet.has(newMediaId)) {
          c.verdict = "PENDING";
          requeued++;
        }
        details.push({ commentId: c.commentId, oldMediaId, newMediaId, status: reason });
      } else if (v === "REPLY_ERROR" && liveSet.has(oldMediaId)) {
        details.push({
          commentId: c.commentId,
          oldMediaId,
          newMediaId: oldMediaId,
          status: fbInfo?.error || "Media ID already matches live Reel (check comment error log)",
        });
      } else {
        unresolved++;
        details.push({
          commentId: c.commentId,
          oldMediaId,
          newMediaId: null,
          status: fbInfo?.error || "No matching live Reel ID found",
        });
      }
    }

    if (repaired > 0 || requeued > 0) {
      saveStore(store);
    }

    return {
      checked: targets.length,
      repaired,
      requeued,
      unresolved,
      usedLiveLookup: fbEnv.isConfigured,
      details,
    };
  }

  public rescanAllComments(
    platform: PlatformType = "FACEBOOK",
  ): { started: boolean; clearedFingerprints: number; runId?: string; reason?: string } {
    if (this.isRunning) {
      return {
        started: false,
        clearedFingerprints: 0,
        reason: "An automation cycle is already running.",
      };
    }
    const store = loadStore();
    let clearedFingerprints = 0;
    if (platform === "INSTAGRAM") {
      for (const k of Object.keys(store.deltaState)) {
        if (k.startsWith("ig:")) {
          delete store.deltaState[k];
          clearedFingerprints++;
        }
      }
      store.meta.igOlderReelsScanCursor = 0;
      store.meta.igInitialSyncCompleted = false;
      this.forceDeepScanNextIg = true;
    } else {
      for (const k of Object.keys(store.deltaState)) {
        if (!k.startsWith("ig:")) {
          delete store.deltaState[k];
          clearedFingerprints++;
        }
      }
      store.meta.olderReelsScanCursor = 0;
      this.forceDeepScanNextFb = true;
    }
    saveStore(store);

    const startRes = this.startCycleInBackground("MANUAL", platform);
    if (!startRes.started) {
      this.forceDeepScanNextFb = false;
      this.forceDeepScanNextIg = false;
    }
    return {
      started: startRes.started,
      clearedFingerprints,
      runId: startRes.runId,
      reason: startRes.reason,
    };
  }
}

export const automationEngine = new AutomationEngine();
