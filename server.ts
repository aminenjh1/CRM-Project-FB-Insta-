import "dotenv/config";
import express from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import { createServer as createViteServer } from "vite";
import type { AutomationSettings, CorrectLetter, ReelRecord } from "./src/shared/types";
import {
  buildCorrectTemplates,
  buildWrongTemplates,
  evaluateUserCommentDetailed,
  filterReelsCatalog,
  isAutoSyncPlaceholder,
  mergeInstagramLinkFields,
  normalizeAlnum,
  paginateItems,
  parseKeywords,
  resolveVerifiedReply,
  sortCommentsNewestFirst,
} from "./src/shared/quizEvaluator";
import { cleanDuplicateData, loadStore, reactivateReadyReels, saveStore } from "./server/store";
import { buildExcelWorkbookBuffer, normalizeVerdict, parseWorkbookBuffer } from "./server/excel";
import { automationEngine } from "./server/engine";
import {
  generateHumanRepliesBatchWithGemini,
  hasGeminiKey,
  SCRIPT_GEMINI_MODELS,
} from "./server/gemini";

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(express.json({ limit: "4mb" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    if ([".xlsx", ".xls", ".csv", ".tsv"].includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error("Only .xlsx, .xls, .csv, and .tsv files are supported."));
    }
  },
});

// Dashboard summary + scheduler status
app.get("/api/dashboard", (_req, res) => {
  res.json(automationEngine.getDashboardSummary());
});

// Settings
app.get("/api/settings", (_req, res) => {
  const store = loadStore();
  res.json({
    settings: store.settings,
    scheduler: automationEngine.getSchedulerState(),
    env: automationEngine.getEnvStatus(),
  });
});

app.put("/api/settings", (req, res) => {
  const store = loadStore();
  const body = (req.body || {}) as Partial<AutomationSettings>;

  const clampInt = (val: unknown, min: number, max: number, fallback: number): number => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
  };

  const nextSettings: AutomationSettings = {
    intervalMinutes: clampInt(body.intervalMinutes, 1, 1440, store.settings.intervalMinutes),
    autoRunEnabled:
      typeof body.autoRunEnabled === "boolean" ? body.autoRunEnabled : store.settings.autoRunEnabled,
    igAutoRunEnabled:
      typeof body.igAutoRunEnabled === "boolean"
        ? body.igAutoRunEnabled
        : store.settings.igAutoRunEnabled,
    igIntervalMinutes: clampInt(
      body.igIntervalMinutes,
      1,
      1440,
      store.settings.igIntervalMinutes,
    ),
    igOffsetMinutes: clampInt(body.igOffsetMinutes, 0, 1439, store.settings.igOffsetMinutes),
    viewsSyncIntervalMinutes: clampInt(
      body.viewsSyncIntervalMinutes,
      5,
      1440,
      store.settings.viewsSyncIntervalMinutes,
    ),
    onlyFirstRowPerMedia:
      typeof body.onlyFirstRowPerMedia === "boolean"
        ? body.onlyFirstRowPerMedia
        : store.settings.onlyFirstRowPerMedia,
    deltaProbeBatchSize: clampInt(body.deltaProbeBatchSize, 1, 50, store.settings.deltaProbeBatchSize),
    maxDeltaProbePerCycle: clampInt(
      body.maxDeltaProbePerCycle,
      0,
      5000,
      store.settings.maxDeltaProbePerCycle,
    ),
    alwaysProbeNewest: clampInt(body.alwaysProbeNewest, 0, 2000, store.settings.alwaysProbeNewest),
    replyChunkSize: clampInt(body.replyChunkSize, 1, 25, store.settings.replyChunkSize),
    requestDelayMs: clampInt(body.requestDelayMs, 0, 10000, store.settings.requestDelayMs),
    executionTimeGuardMinutes: clampInt(
      body.executionTimeGuardMinutes,
      1,
      60,
      store.settings.executionTimeGuardMinutes,
    ),
    dualFilterEnabled:
      typeof body.dualFilterEnabled === "boolean"
        ? body.dualFilterEnabled
        : store.settings.dualFilterEnabled,
    graphApiVersion:
      typeof body.graphApiVersion === "string" && /^v\d+\.\d+$/.test(body.graphApiVersion.trim())
        ? body.graphApiVersion.trim()
        : store.settings.graphApiVersion,
    geminiModels: Array.isArray(body.geminiModels)
      ? body.geminiModels
          .map((m) => String(m).trim())
          .filter((m) => SCRIPT_GEMINI_MODELS.includes(m))
      : store.settings.geminiModels,
  };

  if (nextSettings.geminiModels.length === 0) {
    nextSettings.geminiModels = [...SCRIPT_GEMINI_MODELS];
  }

  store.settings = nextSettings;
  saveStore(store);
  automationEngine.rescheduleAfterSettingsChange();

  res.json({
    settings: store.settings,
    scheduler: automationEngine.getSchedulerState(),
  });
});

// Scheduler actions (start immediately so UI can track live step-by-step progress)
app.post("/api/scheduler/run-now", (req, res) => {
  const platform =
    String(req.body?.platform || "FACEBOOK").toUpperCase() === "INSTAGRAM" ? "INSTAGRAM" : "FACEBOOK";
  const result = automationEngine.startCycleInBackground("MANUAL", platform);
  if (!result.started) {
    res.status(409).json(result);
    return;
  }
  res.status(202).json({
    ...result,
    platform,
    summary: automationEngine.getDashboardSummary(),
  });
});

app.post("/api/scheduler/sync-views", (req, res) => {
  const platform =
    String(req.body?.platform || "FACEBOOK").toUpperCase() === "INSTAGRAM" ? "INSTAGRAM" : "FACEBOOK";
  const result = automationEngine.startCycleInBackground("VIEWS_SYNC", platform);
  if (!result.started) {
    res.status(409).json(result);
    return;
  }
  res.status(202).json({
    ...result,
    platform,
    summary: automationEngine.getDashboardSummary(),
  });
});

app.post("/api/scheduler/toggle", (req, res) => {
  const store = loadStore();
  const platform =
    String(req.body?.platform || "FACEBOOK").toUpperCase() === "INSTAGRAM" ? "INSTAGRAM" : "FACEBOOK";
  if (platform === "INSTAGRAM") {
    const nextEnabled =
      typeof req.body?.enabled === "boolean" ? req.body.enabled : !store.settings.igAutoRunEnabled;
    store.settings.igAutoRunEnabled = nextEnabled;
  } else {
    const nextEnabled =
      typeof req.body?.enabled === "boolean" ? req.body.enabled : !store.settings.autoRunEnabled;
    store.settings.autoRunEnabled = nextEnabled;
  }
  saveStore(store);
  automationEngine.rescheduleAfterSettingsChange();
  res.json({
    platform,
    settings: store.settings,
    scheduler: automationEngine.getSchedulerState(),
  });
});

app.post("/api/scheduler/reset-delta", (_req, res) => {
  const store = loadStore();
  const cleared = Object.keys(store.deltaState).length;
  store.deltaState = {};
  store.meta.olderReelsScanCursor = 0;
  store.meta.igOlderReelsScanCursor = 0;
  saveStore(store);
  res.json({ clearedFingerprints: cleared });
});

app.post("/api/scheduler/rescan-all", (req, res) => {
  const platform =
    String(req.body?.platform || "FACEBOOK").toUpperCase() === "INSTAGRAM" ? "INSTAGRAM" : "FACEBOOK";
  const result = automationEngine.rescanAllComments(platform);
  if (!result.started) {
    res.status(409).json(result);
    return;
  }
  res.status(202).json({
    ...result,
    platform,
    summary: automationEngine.getDashboardSummary(),
  });
});

app.post("/api/maintenance/clean-duplicates", (_req, res) => {
  const store = loadStore();
  const result = cleanDuplicateData(store);
  res.json(result);
});

app.post("/api/reels/reactivate-ready", (_req, res) => {
  const store = loadStore();
  const result = reactivateReadyReels(store);
  res.json(result);
});

// Reels CRUD
app.get("/api/reels", (req, res) => {
  const store = loadStore();
  const search = String(req.query.search || "");
  const status = String(req.query.status || "all");
  const filtered = filterReelsCatalog(store.reels, status, search);
  res.json({ reels: filtered, total: store.reels.length });
});

function validateCorrectOption(val: unknown): CorrectLetter {
  const s = String(val || "").trim().toUpperCase();
  if (s === "A" || s === "B" || s === "C" || s === "D") return s;
  return "B";
}

app.post("/api/reels", (req, res) => {
  const store = loadStore();
  const body = req.body || {};
  const mediaId = String(body.mediaId || "").trim();
  const title = String(body.title || "").trim();
  if (!mediaId || !title) {
    res.status(400).json({ error: "Media ID and Quiz Title are required." });
    return;
  }
  if (store.reels.some((r) => r.mediaId === mediaId)) {
    res.status(409).json({ error: `A Reel with Media ID "${mediaId}" already exists.` });
    return;
  }

  const correctOption = validateCorrectOption(body.correctOption);
  const correctReplies = Array.isArray(body.correctReplies)
    ? body.correctReplies.map((s: unknown) => String(s).trim()).filter(Boolean)
    : [];
  const wrongReplies = Array.isArray(body.wrongReplies)
    ? body.wrongReplies.map((s: unknown) => String(s).trim()).filter(Boolean)
    : [];

  const reel: ReelRecord = {
    mediaId,
    ...(typeof body.igMediaId === "string" && body.igMediaId.trim()
      ? { igMediaId: body.igMediaId.trim() }
      : {}),
    title,
    correctOption,
    correctReplies: correctReplies.length > 0 ? correctReplies : buildCorrectTemplates(correctOption),
    wrongReplies: wrongReplies.length > 0 ? wrongReplies : buildWrongTemplates(correctOption),
    correctKeywords: parseKeywords(body.correctKeywords),
    wrongKeywords: parseKeywords(body.wrongKeywords),
    active: body.active !== false,
    views: body.views === "" || body.views === null || body.views === undefined ? null : Math.max(0, Math.round(Number(body.views) || 0)),
    updatedAt: new Date().toISOString(),
    source: "MANUAL",
  };

  store.reels.unshift(reel);
  saveStore(store);
  res.status(201).json({ reel });
});

app.put("/api/reels/:mediaId", (req, res) => {
  const store = loadStore();
  const targetId = decodeURIComponent(req.params.mediaId);
  const idx = store.reels.findIndex((r) => r.mediaId === targetId);
  if (idx === -1) {
    res.status(404).json({ error: "Reel not found." });
    return;
  }

  const existing = store.reels[idx];
  const body = req.body || {};
  const nextOption = body.correctOption ? validateCorrectOption(body.correctOption) : existing.correctOption;

  const updated: ReelRecord = {
    ...existing,
    mediaId: typeof body.mediaId === "string" && body.mediaId.trim() ? body.mediaId.trim() : existing.mediaId,
    igMediaId:
      body.igMediaId !== undefined
        ? String(body.igMediaId || "").trim() || undefined
        : existing.igMediaId,
    title: typeof body.title === "string" && body.title.trim() ? body.title.trim() : existing.title,
    correctOption: nextOption,
    correctReplies: Array.isArray(body.correctReplies)
      ? body.correctReplies.map((s: unknown) => String(s).trim()).filter(Boolean).slice(0, 10)
      : existing.correctReplies,
    wrongReplies: Array.isArray(body.wrongReplies)
      ? body.wrongReplies.map((s: unknown) => String(s).trim()).filter(Boolean).slice(0, 10)
      : existing.wrongReplies,
    correctKeywords: body.correctKeywords !== undefined ? parseKeywords(body.correctKeywords) : existing.correctKeywords,
    wrongKeywords: body.wrongKeywords !== undefined ? parseKeywords(body.wrongKeywords) : existing.wrongKeywords,
    active: typeof body.active === "boolean" ? body.active : existing.active,
    manuallyPaused:
      typeof body.active === "boolean" ? !body.active : existing.manuallyPaused,
    pauseReason:
      typeof body.active === "boolean"
        ? body.active
          ? undefined
          : "Paused manually"
        : existing.pauseReason,
    views:
      body.views !== undefined
        ? body.views === "" || body.views === null
          ? null
          : Math.max(0, Math.round(Number(body.views) || 0))
        : existing.views,
    updatedAt: new Date().toISOString(),
  };

  store.reels[idx] = updated;
  saveStore(store);
  res.json({ reel: updated });
});

app.delete("/api/reels/:mediaId", (req, res) => {
  const store = loadStore();
  const targetId = decodeURIComponent(req.params.mediaId);
  const before = store.reels.length;
  store.reels = store.reels.filter((r) => r.mediaId !== targetId);
  if (store.reels.length === before) {
    res.status(404).json({ error: "Reel not found." });
    return;
  }
  saveStore(store);
  res.json({ deleted: targetId, remaining: store.reels.length });
});

// Processed comments log
app.get("/api/comments", (req, res) => {
  const store = loadStore();
  const search = String(req.query.search || "").trim().toLowerCase();
  const verdict = String(req.query.verdict || "ALL").toUpperCase();
  const platform = String(req.query.platform || "ALL").toUpperCase();
  const requestedPage = Number(req.query.page || 1);
  const requestedPageSize = Number(req.query.pageSize || 25);

  let filtered = store.processedComments;
  if (platform === "FACEBOOK" || platform === "INSTAGRAM") {
    filtered = filtered.filter((c) => (c.platform || "FACEBOOK") === platform);
  }
  if (verdict !== "ALL") {
    if (verdict === "CORRECT" || verdict === "WRONG") {
      filtered = filtered.filter((c) => c.verdict.toUpperCase().startsWith(verdict));
    } else if (verdict === "IGNORED" || verdict === "IGNORE") {
      filtered = filtered.filter((c) => {
        const v = c.verdict.toUpperCase();
        return v === "IGNORED" || v === "IGNORE";
      });
    } else {
      filtered = filtered.filter((c) => c.verdict.toUpperCase() === verdict);
    }
  }
  if (search) {
    filtered = filtered.filter(
      (c) =>
        c.commentId.toLowerCase().includes(search) ||
        c.mediaId.toLowerCase().includes(search) ||
        c.userName.toLowerCase().includes(search) ||
        c.userComment.toLowerCase().includes(search),
    );
  }

  filtered = sortCommentsNewestFirst(filtered);
  const paged = paginateItems(filtered, requestedPage, requestedPageSize, 200);
  res.json({
    comments: paged.items,
    total: store.processedComments.length,
    filteredTotal: paged.totalItems,
    page: paged.page,
    pageSize: paged.pageSize,
    totalPages: paged.totalPages,
  });
});

app.patch("/api/comments/:commentId", (req, res) => {
  const store = loadStore();
  const cid = decodeURIComponent(req.params.commentId);
  const target = store.processedComments.find((c) => c.commentId === cid);
  if (!target) {
    res.status(404).json({ error: "Comment not found." });
    return;
  }
  const allowed = [
    "PENDING",
    "IGNORED",
    "CORRECT (AI)",
    "CORRECT (SHEET)",
    "WRONG (AI)",
    "WRONG (SHEET)",
    "ALREADY_REPLIED",
    "SKIPPED_ADMIN",
    "REPLY_ERROR",
  ];
  const nextVerdict = normalizeVerdict(req.body?.verdict);
  if (!allowed.includes(nextVerdict)) {
    res.status(400).json({ error: "Invalid verdict value." });
    return;
  }
  target.verdict = nextVerdict;
  if (!target.timestamp) {
    target.timestamp = new Date().toISOString();
  }
  saveStore(store);
  res.json({ comment: target });
});

app.delete("/api/comments/:commentId", (req, res) => {
  const store = loadStore();
  const cid = decodeURIComponent(req.params.commentId);
  const before = store.processedComments.length;
  store.processedComments = store.processedComments.filter((c) => c.commentId !== cid);
  if (store.processedComments.length === before) {
    res.status(404).json({ error: "Comment not found." });
    return;
  }
  saveStore(store);
  res.json({ deleted: cid, remaining: store.processedComments.length });
});

app.post("/api/comments/repair-errors", async (_req, res) => {
  try {
    const result = await automationEngine.repairErrorCommentMediaIds();
    res.json(result);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : "Failed to repair comment Media IDs.",
    });
  }
});

// Live comment evaluation tester (deterministic + optional Gemini reply draft)
app.post("/api/evaluate", async (req, res) => {
  const store = loadStore();
  const mediaId = String(req.body?.mediaId || "").trim();
  const message = String(req.body?.message || "").trim();
  const useAi = Boolean(req.body?.useAi);

  if (!message) {
    res.status(400).json({ error: "Please enter a comment message to evaluate." });
    return;
  }
  const reel = store.reels.find((r) => r.mediaId === mediaId);
  if (!reel) {
    res.status(404).json({ error: "Selected Reel was not found." });
    return;
  }

  const detailed = evaluateUserCommentDetailed(
    message,
    reel.correctOption,
    reel.correctKeywords,
    reel.wrongKeywords,
  );

  let aiDraft: { verdict: string; reply: string; modelUsed: string | null } | null = null;
  let aiError: string | null = null;

  if (useAi) {
    if (!hasGeminiKey()) {
      aiError = "GEMINI_API_KEY is not configured in server environment.";
    } else {
      const batch = await generateHumanRepliesBatchWithGemini(
        [
          {
            idx: 0,
            reel,
            userComment: message,
            deterministicVerdict: detailed.verdict,
          },
        ],
        store.settings.geminiModels,
      );
      if (batch.results[0]) {
        const checked = resolveVerifiedReply({
          deterministicVerdict: detailed.verdict,
          correctOption: reel.correctOption,
          correctReplies: reel.correctReplies,
          wrongReplies: reel.wrongReplies,
          aiResult: batch.results[0],
          pickIndex: 0,
        });
        aiDraft = {
          verdict: checked.verdict,
          reply: checked.replyText,
          modelUsed: checked.source === "AI" ? batch.modelUsed : "TABLE_FALLBACK",
        };
        if (checked.rejectedAiReason) {
          aiError = `${checked.rejectedAiReason} — fell back to verified table reply.`;
        }
      } else {
        aiError = batch.quotaExhausted
          ? "Gemini quota reached; fallback Sheet template would be used."
          : "Gemini could not generate a draft for this comment.";
      }
    }
  }

  const templatePool =
    detailed.verdict === "CORRECT"
      ? reel.correctReplies
      : detailed.verdict === "WRONG"
        ? reel.wrongReplies
        : [];
  const sheetFallback = templatePool[0] || null;

  res.json({
    reel: { mediaId: reel.mediaId, title: reel.title, correctOption: reel.correctOption },
    deterministic: detailed,
    sheetFallback,
    aiDraft,
    aiError,
  });
});

// Run history
app.get("/api/runs", (_req, res) => {
  const store = loadStore();
  res.json({ runs: store.runs });
});

// Excel Import & Export
app.post("/api/excel/import", (req, res) => {
  upload.single("file")(req, res, (err: unknown) => {
    if (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Invalid file upload." });
      return;
    }
    if (!req.file?.buffer) {
      res.status(400).json({ error: "No file received. Choose an .xlsx, .xls, or .csv file." });
      return;
    }

    const mode = String(req.body?.mode || "merge").toLowerCase() === "replace" ? "replace" : "merge";

    try {
      const parsed = parseWorkbookBuffer(req.file.buffer);
      const store = loadStore();

      let addedReels = 0;
      let updatedReels = 0;
      let addedComments = 0;

      const prevById = new Map<string, ReelRecord>();
      const prevByTitle = new Map<string, ReelRecord>();
      for (const prev of store.reels) {
        if (prev.mediaId) prevById.set(prev.mediaId.trim(), prev);
        const normTitle = normalizeAlnum(prev.title).slice(0, 80);
        if (normTitle.length >= 12 && (!prevByTitle.has(normTitle) || prev.igMediaId)) {
          prevByTitle.set(normTitle, prev);
        }
      }

      if (mode === "replace") {
        store.reels = parsed.reels.map((incoming) => {
          const prevByKey = prevById.get(incoming.mediaId.trim());
          const normTitle = normalizeAlnum(incoming.title).slice(0, 80);
          const prevMatch = prevByKey || (normTitle.length >= 12 ? prevByTitle.get(normTitle) : undefined);
          return mergeInstagramLinkFields(incoming, prevMatch);
        });
        addedReels = store.reels.length;
        if (parsed.comments.length > 0) {
          store.processedComments = parsed.comments;
          addedComments = parsed.comments.length;
        }
      } else {
        const reelMergeKey = (r: ReelRecord): string =>
          isAutoSyncPlaceholder(r.mediaId)
            ? `${r.mediaId}||${normalizeAlnum(r.title).slice(0, 80)}`
            : r.mediaId;

        const indexByKey = new Map<string, number>();
        const liveIdxByTitle = new Map<string, number>();
        store.reels.forEach((r, idx) => {
          indexByKey.set(reelMergeKey(r), idx);
          if (!isAutoSyncPlaceholder(r.mediaId)) {
            const normTitle = normalizeAlnum(r.title).slice(0, 80);
            if (normTitle.length >= 12) liveIdxByTitle.set(normTitle, idx);
          }
        });

        for (const incoming of parsed.reels) {
          const key = reelMergeKey(incoming);
          const normIncomingTitle = normalizeAlnum(incoming.title).slice(0, 80);
          // Skip re-adding an AUTO_SYNC_* placeholder if a live Reel with the exact same title is already linked
          if (
            isAutoSyncPlaceholder(incoming.mediaId) &&
            normIncomingTitle.length >= 12 &&
            liveIdxByTitle.has(normIncomingTitle)
          ) {
            const liveIdx = liveIdxByTitle.get(normIncomingTitle)!;
            mergeInstagramLinkFields(store.reels[liveIdx], incoming);
            continue;
          }

          const existingIdx = indexByKey.get(key);
          if (existingIdx !== undefined) {
            const prev = store.reels[existingIdx];
            const merged: ReelRecord = {
              ...prev,
              ...incoming,
              manuallyPaused: incoming.manuallyPaused,
              pauseReason: incoming.active ? undefined : incoming.pauseReason,
              views: incoming.views ?? prev.views,
            };
            mergeInstagramLinkFields(merged, prev);
            mergeInstagramLinkFields(merged, incoming);
            store.reels[existingIdx] = merged;
            updatedReels++;
          } else {
            const titlePrev = normIncomingTitle.length >= 12 ? prevByTitle.get(normIncomingTitle) : undefined;
            mergeInstagramLinkFields(incoming, titlePrev);
            indexByKey.set(key, store.reels.length);
            if (!isAutoSyncPlaceholder(incoming.mediaId) && normIncomingTitle.length >= 12) {
              liveIdxByTitle.set(normIncomingTitle, store.reels.length);
            }
            store.reels.push(incoming);
            addedReels++;
          }
        }

        const existingCommentIds = new Set(store.processedComments.map((c) => c.commentId));
        for (const c of parsed.comments) {
          if (!existingCommentIds.has(c.commentId)) {
            store.processedComments.push(c);
            existingCommentIds.add(c.commentId);
            addedComments++;
          }
        }
      }

      saveStore(store);

      res.json({
        mode,
        sheetsFound: parsed.sheetsFound,
        addedReels,
        updatedReels,
        addedComments,
        totalReels: store.reels.length,
        totalComments: store.processedComments.length,
      });
    } catch (parseErr) {
      res.status(400).json({
        error: `Could not parse spreadsheet: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
      });
    }
  });
});

app.get("/api/excel/export", (_req, res) => {
  try {
    const store = loadStore();
    const buf = buildExcelWorkbookBuffer(
      store.reels,
      store.processedComments,
      store.settings.onlyFirstRowPerMedia,
    );
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="QuizLab_Defi_Export.xlsx"');
    res.setHeader("Content-Length", String(buf.length));
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(buf);
  } catch (err) {
    res.status(500).json({
      error: `Failed to export Excel workbook: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
});

app.get("/api/excel/template", (_req, res) => {
  try {
    const sampleReels: ReelRecord[] = [
      {
        mediaId: "AUTO_SYNC_REEL_ID_259",
        title: "Exemple — Question : Quelle est la capitale de la France ? | A: Lyon | B: Paris | C: Marseille | D: Lille",
        correctOption: "B",
        correctReplies: buildCorrectTemplates("B"),
        wrongReplies: buildWrongTemplates("B"),
        correctKeywords: ["paris", "b", "2", "deux"],
        wrongKeywords: ["lyon", "marseille", "lille", "a", "c", "d"],
        active: true,
        views: null,
        updatedAt: new Date().toISOString(),
        source: "MANUAL",
      },
    ];
    const buf = buildExcelWorkbookBuffer(sampleReels, [], true);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="QuizLab_Defi_Template.xlsx"');
    res.setHeader("Content-Length", String(buf.length));
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(buf);
  } catch (err) {
    res.status(500).json({
      error: `Failed to generate Excel template: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
});

async function startServer() {
  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get("*", (_req, res) => {
        res.sendFile(path.resolve(distDir, "index.html"));
      });
    }
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`QuizLab Défi Automation server listening on http://localhost:${PORT}`);
    automationEngine.start();
  });
}

void startServer();
