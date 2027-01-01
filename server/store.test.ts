import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanDuplicateData,
  DEFAULT_SETTINGS,
  reactivateReadyReels,
  removeSeedTestCommentsNotInCatalog,
  type StoreData,
} from "./store";
import { buildCorrectTemplates, buildWrongTemplates } from "../src/shared/quizEvaluator";

function makeStore(): StoreData {
  return {
    reels: [],
    processedComments: [],
    deltaState: {},
    runs: [],
    settings: { ...DEFAULT_SETTINGS },
    meta: {
      lastRunAt: null,
      lastRunFinishedAt: null,
      lastViewsSyncAt: null,
      lastCleanupAt: null,
      olderReelsScanCursor: 0,
    },
  };
}

test("cleanDuplicateData merges duplicate live Reels, drops linked AUTO_SYNC, reactivates ready Reels, and keeps best comment verdict", () => {
  const store = makeStore();
  store.reels = [
    {
      mediaId: "1402910556233593_122199999001",
      title: "La cour de Versailles — Quel roi en 1682 ?",
      correctOption: "B",
      correctReplies: buildCorrectTemplates("B"),
      wrongReplies: buildWrongTemplates("B"),
      correctKeywords: ["b"],
      wrongKeywords: ["a"],
      active: false,
      source: "FACEBOOK_SYNC",
      views: 500,
      updatedAt: "2026-12-23T10:00:00.000Z",
    },
    {
      mediaId: "1402910556233593_122199999001",
      title: "La cour de Versailles — Quel roi en 1682 ?",
      correctOption: "C",
      correctReplies: ["Exact ! Louis XIV en 1682."],
      wrongReplies: ["C'était Louis XIV (C)."],
      correctKeywords: ["louis xiv", "c"],
      wrongKeywords: ["henri iv"],
      active: false,
      source: "IMPORT",
      views: null,
      updatedAt: "2026-12-23T10:05:00.000Z",
    },
    {
      mediaId: "AUTO_SYNC_REEL_ID_254",
      title: "La cour de Versailles — Quel roi en 1682 ?",
      correctOption: "C",
      correctReplies: ["Exact ! Louis XIV en 1682."],
      wrongReplies: ["C'était Louis XIV (C)."],
      correctKeywords: ["louis xiv"],
      wrongKeywords: ["henri iv"],
      active: true,
      source: "IMPORT",
      views: null,
      updatedAt: "2026-12-23T09:00:00.000Z",
    },
    {
      mediaId: "1402910556233593_122199999002",
      title: "Manuel pause test",
      correctOption: "A",
      correctReplies: ["Oui A"],
      wrongReplies: ["Non A"],
      correctKeywords: ["a"],
      wrongKeywords: ["b"],
      active: false,
      manuallyPaused: true,
      pauseReason: "Paused manually",
      source: "IMPORT",
      views: 100,
      updatedAt: "2026-12-23T09:00:00.000Z",
    },
    {
      mediaId: "1402910556233593_122199999003",
      title: "Unlinked FB post without table match",
      correctOption: "B",
      correctReplies: buildCorrectTemplates("B"),
      wrongReplies: buildWrongTemplates("B"),
      correctKeywords: ["b"],
      wrongKeywords: ["a"],
      active: false,
      source: "FACEBOOK_SYNC",
      views: null,
      updatedAt: "2026-12-23T09:00:00.000Z",
    },
    {
      mediaId: "AUTO_SYNC_REEL_ID_260",
      title: "Unpublished future Reel about Garonne",
      correctOption: "C",
      correctReplies: ["Bien vu Garonne !"],
      wrongReplies: ["C'était la Garonne."],
      correctKeywords: ["garonne"],
      wrongKeywords: ["tarn"],
      active: true,
      source: "IMPORT",
      views: null,
      updatedAt: "2026-12-23T09:00:00.000Z",
    },
  ];

  store.processedComments = [
    {
      commentId: "c_1",
      mediaId: "1402910556233593_122199999001",
      userName: "Sonia",
      userComment: "C",
      verdict: "PENDING",
      timestamp: "2026-12-23T10:00:00.000Z",
    },
    {
      commentId: "c_1",
      mediaId: "1402910556233593_122199999001",
      userName: "Sonia",
      userComment: "C",
      verdict: "CORRECT (SHEET)",
      timestamp: "2026-12-23T10:01:00.000Z",
    },
  ];

  const stats = cleanDuplicateData(store, false);
  assert.equal(stats.removedDuplicateReels, 1);
  assert.equal(stats.removedLinkedPlaceholders, 1);
  assert.equal(stats.reactivatedReels, 1);
  assert.equal(stats.removedCommentDuplicates, 1);

  const versailles = store.reels.find((r) => r.mediaId === "1402910556233593_122199999001");
  assert.ok(versailles);
  assert.equal(versailles.correctOption, "C");
  assert.equal(versailles.correctReplies[0], "Exact ! Louis XIV en 1682.");
  assert.equal(versailles.views, 500);
  assert.equal(versailles.active, true);
  assert.equal(versailles.source, "IMPORT");

  // Manual pause stays paused
  const manual = store.reels.find((r) => r.mediaId === "1402910556233593_122199999002");
  assert.ok(manual);
  assert.equal(manual.active, false);

  // Unlinked generic FACEBOOK_SYNC stays paused
  const unlinked = store.reels.find((r) => r.mediaId === "1402910556233593_122199999003");
  assert.ok(unlinked);
  assert.equal(unlinked.active, false);

  // Unpublished AUTO_SYNC placeholder is preserved
  assert.ok(store.reels.some((r) => r.mediaId === "AUTO_SYNC_REEL_ID_260"));

  // Best comment verdict preserved
  assert.equal(store.processedComments.length, 1);
  assert.equal(store.processedComments[0].verdict, "CORRECT (SHEET)");
});

test("reactivateReadyReels reactivates only non-manually-paused ready live Reels", () => {
  const store = makeStore();
  store.reels = [
    {
      mediaId: "1402910556233593_1",
      title: "Ready paused IMPORT Reel",
      correctOption: "D",
      correctReplies: ["Bravo D"],
      wrongReplies: ["C'était D"],
      correctKeywords: ["d"],
      wrongKeywords: ["a"],
      active: false,
      source: "IMPORT",
      views: 100,
      updatedAt: "2026-12-23T09:00:00.000Z",
    },
    {
      mediaId: "1402910556233593_2",
      title: "Missing official answer",
      correctOption: "B",
      correctReplies: ["Bravo"],
      wrongReplies: ["Dommage"],
      correctKeywords: [],
      wrongKeywords: [],
      active: false,
      pauseReason: "Missing official answer (A/B/C/D)",
      source: "IMPORT",
      views: null,
      updatedAt: "2026-12-23T09:00:00.000Z",
    },
    {
      mediaId: "1402910556233593_122198841021",
      title: "Sample demo Reel skipped in live mode",
      correctOption: "B",
      correctReplies: ["Bravo"],
      wrongReplies: ["Dommage"],
      correctKeywords: ["b"],
      wrongKeywords: ["a"],
      active: false,
      pauseReason: "Sample demo Reel (skipped in LIVE mode)",
      source: "SEED",
      views: null,
      updatedAt: "2026-12-23T09:00:00.000Z",
    },
  ];
  const res = reactivateReadyReels(store, false);
  assert.equal(res.reactivated, 1);
  assert.equal(res.remainingPaused, 2);
  assert.equal(store.reels[0].active, true);
  assert.equal(store.reels[1].active, false);
  assert.equal(store.reels[2].active, false);
});

test("removeSeedTestCommentsNotInCatalog removes orphan seed test comments only", () => {
  const store = makeStore();
  store.reels = [
    {
      mediaId: "1402910556233593_122129071701492977",
      title: "Live Reel",
      correctOption: "C",
      correctReplies: ["Bravo"],
      wrongReplies: ["Non"],
      correctKeywords: ["c"],
      wrongKeywords: ["a"],
      active: true,
      views: 100,
      updatedAt: "2026-12-24T00:00:00.000Z",
      source: "IMPORT",
    },
  ];
  store.processedComments = [
    {
      commentId: "c_90101",
      mediaId: "1402910556233593_122198841021",
      userName: "Youssef Benali",
      userComment: "B",
      verdict: "CORRECT (AI)",
      timestamp: "2026-12-23T11:41:59.633Z",
    },
    {
      commentId: "122129071701492977_1702714424833569",
      mediaId: "1402910556233593_122129071701492977",
      userName: "Follower",
      userComment: "Reponse?",
      verdict: "ALREADY_REPLIED",
      timestamp: "2026-12-24T00:56:06.687Z",
    },
  ];

  const removed = removeSeedTestCommentsNotInCatalog(store, false);
  assert.equal(removed, 1);
  assert.equal(store.processedComments.length, 1);
  assert.equal(store.processedComments[0].commentId, "122129071701492977_1702714424833569");
});

test("cleanDuplicateData transfers igMediaId from AUTO_SYNC placeholder to matching live Facebook Reel", () => {
  const store = makeStore();
  store.reels = [
    {
      mediaId: "1402910556233593_122127958671492977",
      title: "Périmètre d'un carré — 225 m² : retrouvez le tour complet.",
      correctOption: "C",
      correctReplies: ["Bravo C !"],
      wrongReplies: ["Dommage"],
      correctKeywords: ["60", "c"],
      wrongKeywords: ["45", "a"],
      active: true,
      views: 1200,
      updatedAt: "2026-12-24T10:00:00.000Z",
      source: "IMPORT",
    },
    {
      mediaId: "AUTO_SYNC_REEL_ID_259",
      igMediaId: "18099887766554433",
      igPermalink: "https://www.instagram.com/reel/ABC123/",
      igMatchedScore: 100,
      igViews: 450,
      igUpdatedAt: "2026-12-24T10:15:00.000Z",
      title: "Périmètre d'un carré — 225 m² : retrouvez le tour complet.",
      correctOption: "C",
      correctReplies: ["Bravo C !"],
      wrongReplies: ["Dommage"],
      correctKeywords: ["60", "c"],
      wrongKeywords: ["45", "a"],
      active: true,
      views: null,
      updatedAt: "2026-12-24T09:00:00.000Z",
      source: "IMPORT",
    },
  ];

  const stats = cleanDuplicateData(store, false);
  assert.equal(stats.removedLinkedPlaceholders, 1);
  assert.equal(store.reels.length, 1);
  assert.equal(store.reels[0].mediaId, "1402910556233593_122127958671492977");
  assert.equal(store.reels[0].igMediaId, "18099887766554433");
  assert.equal(store.reels[0].igPermalink, "https://www.instagram.com/reel/ABC123/");
  assert.equal(store.reels[0].igMatchedScore, 100);
  assert.equal(store.reels[0].igViews, 450);
  assert.equal(DEFAULT_SETTINGS.maxDeltaProbePerCycle, 0);
});

