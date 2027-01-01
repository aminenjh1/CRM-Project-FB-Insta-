import fs from "fs";
import path from "path";
import type {
  AutomationRunRecord,
  AutomationSettings,
  ProcessedCommentRecord,
  ReelRecord,
} from "../src/shared/types";
import {
  buildCorrectTemplates,
  buildWrongTemplates,
  isAutoSyncPlaceholder,
  isGenericFallbackTemplates,
  isSeedTestCommentNotInCatalog,
  mergeInstagramLinkFields,
  normalizeAlnum,
  shouldAutoReactivateReel,
} from "../src/shared/quizEvaluator";
import { SCRIPT_GEMINI_MODELS } from "./gemini";

export interface StoreData {
  reels: ReelRecord[];
  processedComments: ProcessedCommentRecord[];
  deltaState: Record<string, string>;
  runs: AutomationRunRecord[];
  settings: AutomationSettings;
  meta: {
    lastRunAt: string | null;
    lastRunFinishedAt: string | null;
    igLastRunAt?: string | null;
    igLastRunFinishedAt?: string | null;
    lastViewsSyncAt: string | null;
    igLastViewsSyncAt?: string | null;
    lastCleanupAt: string | null;
    olderReelsScanCursor: number;
    igOlderReelsScanCursor?: number;
    igInitialSyncCompleted?: boolean;
  };
}

export const DEFAULT_SETTINGS: AutomationSettings = {
  intervalMinutes: 30,
  autoRunEnabled: true,
  igAutoRunEnabled: true,
  igIntervalMinutes: 30,
  igOffsetMinutes: 15,
  viewsSyncIntervalMinutes: 60,
  onlyFirstRowPerMedia: true,
  deltaProbeBatchSize: 50,
  maxDeltaProbePerCycle: 0,
  alwaysProbeNewest: 300,
  replyChunkSize: 10,
  requestDelayMs: 250,
  executionTimeGuardMinutes: 15,
  dualFilterEnabled: true,
  graphApiVersion: process.env.FB_GRAPH_API_VERSION || "v27.0",
  geminiModels: [...SCRIPT_GEMINI_MODELS],
};

const DATA_DIR = path.resolve(process.cwd(), "data");
const STORE_PATH = path.resolve(DATA_DIR, "store.json");

function buildSeedData(): StoreData {
  const now = Date.now();
  const iso = (offsetMin: number) => new Date(now - offsetMin * 60 * 1000).toISOString();

  const seedReels: ReelRecord[] = [
    {
      mediaId: "1402910556233593_122198841021",
      title: "Mont Blanc — Question : Quelle est l'altitude officielle du Mont Blanc ? | A: 4 607 m | B: 4 805 m | C: 5 102 m | D: 4 478 m",
      correctOption: "B",
      correctReplies: buildCorrectTemplates("B"),
      wrongReplies: buildWrongTemplates("B"),
      correctKeywords: ["4805", "4 805", "4805 m", "b", "2", "deux"],
      wrongKeywords: ["4607", "5102", "4478", "a", "c", "d", "1", "3", "4"],
      active: true,
      views: 48250,
      updatedAt: iso(95),
      source: "SEED",
    },
    {
      mediaId: "1402910556233593_122198840890",
      title: "Révolution française — Question : En quelle année a eu lieu la prise de la Bastille ? | A: 1776 | B: 1799 | C: 1789 | D: 1804",
      correctOption: "C",
      correctReplies: buildCorrectTemplates("C"),
      wrongReplies: buildWrongTemplates("C"),
      correctKeywords: ["1789", "bastille", "c", "3", "trois"],
      wrongKeywords: ["1776", "1799", "1804", "a", "b", "d"],
      active: true,
      views: 64120,
      updatedAt: iso(210),
      source: "SEED",
    },
    {
      mediaId: "1402910556233593_122198840512",
      title: "Système solaire — Question : Quelle planète est surnommée la planète rouge ? | A: Vénus | B: Mars | C: Jupiter | D: Mercure",
      correctOption: "B",
      correctReplies: buildCorrectTemplates("B"),
      wrongReplies: buildWrongTemplates("B"),
      correctKeywords: ["mars", "oxyde de fer", "b", "2"],
      wrongKeywords: ["venus", "jupiter", "mercure", "a", "c", "d"],
      active: true,
      views: 31940,
      updatedAt: iso(420),
      source: "SEED",
    },
    {
      mediaId: "1402910556233593_122198840104",
      title: "Peinture — Question : Qui a peint La Nuit étoilée en 1889 ? | A: Claude Monet | B: Pablo Picasso | C: Vincent van Gogh | D: Paul Cézanne",
      correctOption: "C",
      correctReplies: buildCorrectTemplates("C"),
      wrongReplies: buildWrongTemplates("C"),
      correctKeywords: ["van gogh", "vincent van gogh", "gogh", "c", "3"],
      wrongKeywords: ["monet", "picasso", "cezanne", "a", "b", "d"],
      active: true,
      views: 52780,
      updatedAt: iso(640),
      source: "SEED",
    },
    {
      mediaId: "1402910556233593_122198839780",
      title: "Géographie — Question : Quelle est la capitale de l'Australie ? | A: Sydney | B: Melbourne | C: Perth | D: Canberra",
      correctOption: "D",
      correctReplies: buildCorrectTemplates("D"),
      wrongReplies: buildWrongTemplates("D"),
      correctKeywords: ["canberra", "d", "4", "quatre"],
      wrongKeywords: ["sydney", "melbourne", "perth", "a", "b", "c"],
      active: true,
      views: 89410,
      updatedAt: iso(890),
      source: "SEED",
    },
    {
      mediaId: "1402910556233593_122198839240",
      title: "Littérature — Question : Qui a écrit Les Misérables ? | A: Émile Zola | B: Victor Hugo | C: Albert Camus | D: Alexandre Dumas",
      correctOption: "B",
      correctReplies: buildCorrectTemplates("B"),
      wrongReplies: buildWrongTemplates("B"),
      correctKeywords: ["victor hugo", "hugo", "b", "2"],
      wrongKeywords: ["zola", "camus", "dumas", "a", "c", "d"],
      active: true,
      views: 44600,
      updatedAt: iso(1120),
      source: "SEED",
    },
    {
      mediaId: "1402910556233593_122198838910",
      title: "Chimie — Question : Quel est le symbole chimique de l'or ? | A: Au | B: Ag | C: Fe | D: Cu",
      correctOption: "A",
      correctReplies: buildCorrectTemplates("A"),
      wrongReplies: buildWrongTemplates("A"),
      correctKeywords: ["au", "aurum", "a", "1", "un"],
      wrongKeywords: ["ag", "argent", "fe", "cu", "b", "c", "d"],
      active: true,
      views: 27310,
      updatedAt: iso(1500),
      source: "SEED",
    },
    {
      mediaId: "1402910556233593_122198838402",
      title: "Océans — Question : Quel est le plus grand océan de la Terre ? | A: Atlantique | B: Indien | C: Pacifique | D: Arctique",
      correctOption: "C",
      correctReplies: buildCorrectTemplates("C"),
      wrongReplies: buildWrongTemplates("C"),
      correctKeywords: ["pacifique", "c", "3"],
      wrongKeywords: ["atlantique", "indien", "arctique", "a", "b", "d"],
      active: true,
      views: 38900,
      updatedAt: iso(1850),
      source: "SEED",
    },
    {
      mediaId: "1402910556233593_122198837885",
      title: "Architecture — Question : Dans quelle ville se trouve la Sagrada Família ? | A: Madrid | B: Lisbonne | C: Milan | D: Barcelone",
      correctOption: "D",
      correctReplies: buildCorrectTemplates("D"),
      wrongReplies: buildWrongTemplates("D"),
      correctKeywords: ["barcelone", "barcelona", "gaudi", "d", "4"],
      wrongKeywords: ["madrid", "lisbonne", "milan", "a", "b", "c"],
      active: true,
      views: 19240,
      updatedAt: iso(2400),
      source: "SEED",
    },
    {
      mediaId: "1402910556233593_122198837300",
      title: "Physique — Question : Qui a formulé la théorie de la relativité générale ? | A: Isaac Newton | B: Albert Einstein | C: Niels Bohr | D: Galilée",
      correctOption: "B",
      correctReplies: buildCorrectTemplates("B"),
      wrongReplies: buildWrongTemplates("B"),
      correctKeywords: ["einstein", "albert einstein", "b", "2"],
      wrongKeywords: ["newton", "bohr", "galilee", "a", "c", "d"],
      active: true,
      views: 55100,
      updatedAt: iso(2880),
      source: "SEED",
    },
    {
      mediaId: "AUTO_SYNC_REEL_ID_361",
      title: "Musique classique — Question : Combien de cordes possède un violon standard ? | A: 4 | B: 5 | C: 6 | D: 8",
      correctOption: "A",
      correctReplies: buildCorrectTemplates("A"),
      wrongReplies: buildWrongTemplates("A"),
      correctKeywords: ["4", "quatre", "4 cordes", "a", "1"],
      wrongKeywords: ["5", "6", "8", "b", "c", "d"],
      active: true,
      views: null,
      updatedAt: iso(30),
      source: "SEED",
    },
    {
      mediaId: "AUTO_SYNC_REEL_ID_362",
      title: "Histoire antique — Question : Quelle merveille du monde se trouvait à Alexandrie ? | A: Le Colosse | B: Le Phare | C: Les Jardins | D: Le Temple d'Artémis",
      correctOption: "B",
      correctReplies: buildCorrectTemplates("B"),
      wrongReplies: buildWrongTemplates("B"),
      correctKeywords: ["phare", "le phare", "b", "2"],
      wrongKeywords: ["colosse", "jardins", "temple", "a", "c", "d"],
      active: true,
      views: null,
      updatedAt: iso(15),
      source: "SEED",
    },
  ];

  const seedComments: ProcessedCommentRecord[] = [
    { commentId: "c_90101", mediaId: "1402910556233593_122198841021", userName: "Youssef Benali", userComment: "B sans hésiter, 4805 m !", verdict: "CORRECT (AI)", timestamp: iso(12), replyText: "@Youssef Benali Bien vu ! La dernière mesure officielle fixe bien le sommet à 4 805 m environ." },
    { commentId: "c_90102", mediaId: "1402910556233593_122198841021", userName: "Claire Moreau", userComment: "C'est la A", verdict: "WRONG (SHEET)", timestamp: iso(14), replyText: "@Claire Moreau Pas cette fois ! La bonne réponse était la B. Merci d'avoir tenté le défi !" },
    { commentId: "c_90103", mediaId: "1402910556233593_122198840890", userName: "Nadia Mansouri", userComment: "1789 évidemment", verdict: "CORRECT (AI)", timestamp: iso(25), replyText: "@Nadia Mansouri Exactement, le 14 juillet 1789 reste un tournant majeur de l'histoire de France !" },
    { commentId: "c_90104", mediaId: "1402910556233593_122198839780", userName: "Karim Haddad", userComment: "Sydney !", verdict: "WRONG (AI)", timestamp: iso(35), replyText: "@Karim Haddad Piège classique ! C'est bien Canberra (D), choisie en compromis entre Sydney et Melbourne." },
    { commentId: "c_90105", mediaId: "1402910556233593_122198839780", userName: "Sophie Laurent", userComment: "Canberra, la D", verdict: "CORRECT (AI)", timestamp: iso(40), replyText: "@Sophie Laurent Bien joué, beaucoup tombent dans le piège de Sydney mais c'est bien Canberra !" },
    { commentId: "c_90106", mediaId: "1402910556233593_122198840512", userName: "Mehdi Toumi", userComment: "Je sais pas du tout, explique-moi", verdict: "PENDING", timestamp: iso(8) },
    { commentId: "c_90107", mediaId: "1402910556233593_122198840104", userName: "Inès Kaci", userComment: "C Van Gogh", verdict: "PENDING", timestamp: iso(6) },
    { commentId: "c_90108", mediaId: "1402910556233593_122198839240", userName: "Antoine Bernard", userComment: "Victor hugo", verdict: "PENDING", timestamp: iso(4) },
    { commentId: "c_90109", mediaId: "1402910556233593_122198838910", userName: "Salma Idrissi", userComment: "Option A", verdict: "CORRECT (SHEET)", timestamp: iso(62), replyText: "@Salma Idrissi Exactement ! C'est bien la bonne réponse (A). Bravo pour votre culture générale !" },
    { commentId: "c_90110", mediaId: "1402910556233593_122198838910", userName: "Julien Petit", userComment: "Ag c'est l'argent donc A pour l'or", verdict: "CORRECT (AI)", timestamp: iso(68), replyText: "@Julien Petit Belle déduction ! Au vient du latin aurum, qui signifie bien or." },
    { commentId: "c_90111", mediaId: "1402910556233593_122198838402", userName: "Camille Leroy", userComment: "Le Pacifique bien sûr", verdict: "CORRECT (AI)", timestamp: iso(88), replyText: "@Camille Leroy Tout juste ! Il couvre à lui seul près d'un tiers de la surface terrestre." },
    { commentId: "c_90112", mediaId: "1402910556233593_122198841021", userName: "Omar Ziani", userComment: "🔥🔥🔥", verdict: "IGNORED", timestamp: iso(92) },
    { commentId: "c_90113", mediaId: "1402910556233593_122198840890", userName: "Lucas Mercier", userComment: "@thomas.dupont regarde ça", verdict: "IGNORED", timestamp: iso(110) },
    { commentId: "c_90114", mediaId: "1402910556233593_122198837300", userName: "Amélie Girard", userComment: "Einstein B", verdict: "ALREADY_REPLIED", timestamp: iso(140) },
    { commentId: "c_90115", mediaId: "1402910556233593_122198837300", userName: "QuizLab Défi", userComment: "Réponse expliquée demain en story !", verdict: "SKIPPED_ADMIN", timestamp: iso(150) },
    { commentId: "c_90116", mediaId: "1402910556233593_122198839240", userName: "Rami Nasser", userComment: "Zola je crois", verdict: "WRONG (AI)", timestamp: iso(185), replyText: "@Rami Nasser Bien essayé, mais Les Misérables est l'œuvre majeure de Victor Hugo (B), publiée en 1862." },
    { commentId: "c_90117", mediaId: "1402910556233593_122198840104", userName: "Hana Chraibi", userComment: "Monet", verdict: "WRONG (SHEET)", timestamp: iso(220), replyText: "@Hana Chraibi La réponse attendue était la C. Une petite hésitation, mais vous ferez mieux au prochain quiz !" },
    { commentId: "c_90118", mediaId: "1402910556233593_122198838402", userName: "Thomas Lefevre", userComment: "A atlantique", verdict: "WRONG (AI)", timestamp: iso(245), replyText: "@Thomas Lefevre L'Atlantique est immense, mais c'est le Pacifique (C) qui remporte la palme haut la main." },
    { commentId: "c_90119", mediaId: "1402910556233593_122198839780", userName: "Sonia Belkacem", userComment: "D", verdict: "REPLY_ERROR", timestamp: iso(305) },
    { commentId: "c_90120", mediaId: "1402910556233593_122198840512", userName: "David Martin", userComment: "Mars", verdict: "CORRECT (SHEET)", timestamp: iso(320), replyText: "@David Martin Bonne réponse ! Vous avez trouvé la réponse exacte (B) sans hésiter." },
  ];

  const deltaState: Record<string, string> = {};
  for (const r of seedReels) {
    if (r.mediaId.includes("_") && !r.mediaId.startsWith("AUTO_SYNC")) {
      const suffix = r.mediaId.split("_")[1];
      deltaState[suffix] = "12:90101";
    }
  }

  const runs: AutomationRunRecord[] = [
    {
      id: "run_seed_003",
      trigger: "SCHEDULED",
      mode: "LIVE",
      status: "COMPLETED",
      startedAt: iso(33),
      finishedAt: iso(31),
      durationMs: 11840,
      liveReels: 9,
      probedCount: 9,
      changedCount: 3,
      newlyQueued: 4,
      answeredAndLiked: 4,
      ignoredCount: 1,
      viewsUpdated: 0,
      throttled: false,
      geminiExhausted: false,
      errorMessage: null,
      logs: [
        { timestamp: iso(33), level: "info", phase: "INIT", message: "Starting scheduled cycle (every 30 min on the clock)." },
        { timestamp: iso(32.8), level: "info", phase: "DELTA_PROBE", message: "Probed 9/9 active live Reels in 1.4s -> 3 Reel(s) have new activity." },
        { timestamp: iso(32.3), level: "info", phase: "SCRAPE", message: "Dual-filter scrape (toplevel + stream) queued 4 new comment(s)." },
        { timestamp: iso(31.2), level: "info", phase: "REPLY", message: "Replied & liked 4 comment(s) (1 batch Gemini call + 1 Graph Batch POST)." },
        { timestamp: iso(31), level: "info", phase: "DONE", message: "Cycle completed in 11.8s. Next run aligned to the next 30-min clock mark." },
      ],
    },
    {
      id: "run_seed_002",
      trigger: "VIEWS_SYNC",
      mode: "LIVE",
      status: "COMPLETED",
      startedAt: iso(66),
      finishedAt: iso(65.7),
      durationMs: 8210,
      liveReels: 10,
      probedCount: 10,
      changedCount: 0,
      newlyQueued: 0,
      answeredAndLiked: 0,
      ignoredCount: 0,
      viewsUpdated: 10,
      throttled: false,
      geminiExhausted: false,
      errorMessage: null,
      logs: [
        { timestamp: iso(66), level: "info", phase: "VIEWS", message: "3-tier Graph API lookup: post_media_view (8), video_insights (2), post_video_views (0)." },
        { timestamp: iso(65.7), level: "info", phase: "DONE", message: "Updated lifetime views for 10/10 live Media IDs." },
      ],
    },
    {
      id: "run_seed_001",
      trigger: "SCHEDULED",
      mode: "LIVE",
      status: "COMPLETED",
      startedAt: iso(98),
      finishedAt: iso(96),
      durationMs: 14320,
      liveReels: 9,
      probedCount: 9,
      changedCount: 2,
      newlyQueued: 3,
      answeredAndLiked: 2,
      ignoredCount: 1,
      viewsUpdated: 0,
      throttled: false,
      geminiExhausted: false,
      errorMessage: null,
      logs: [
        { timestamp: iso(98), level: "info", phase: "INIT", message: "Starting scheduled cycle." },
        { timestamp: iso(97.2), level: "info", phase: "DELTA_PROBE", message: "Probed 9/9 active live Reels -> 2 Reel(s) changed." },
        { timestamp: iso(96), level: "info", phase: "DONE", message: "Cycle completed in 14.3s. Next run aligned to the next 30-min clock mark." },
      ],
    },
  ];

  return {
    reels: seedReels,
    processedComments: seedComments,
    deltaState,
    runs,
    settings: { ...DEFAULT_SETTINGS },
    meta: {
      lastRunAt: iso(33),
      lastRunFinishedAt: iso(31),
      lastViewsSyncAt: iso(65.7),
      lastCleanupAt: iso(66),
      olderReelsScanCursor: 0,
      igInitialSyncCompleted: false,
    },
  };
}

let cachedStore: StoreData | null = null;

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function loadStore(): StoreData {
  if (cachedStore) return cachedStore;
  ensureDir();
  if (fs.existsSync(STORE_PATH)) {
    try {
      const raw = fs.readFileSync(STORE_PATH, "utf-8");
      const parsed = JSON.parse(raw) as Partial<StoreData>;
      const mergedSettings: AutomationSettings = {
        ...DEFAULT_SETTINGS,
        ...(parsed.settings || {}),
      };
      // Restore full-catalog comment probing if a store had saved the temporary 30/30 cap
      if (mergedSettings.maxDeltaProbePerCycle === 30 && mergedSettings.alwaysProbeNewest === 30) {
        mergedSettings.maxDeltaProbePerCycle = DEFAULT_SETTINGS.maxDeltaProbePerCycle;
        mergedSettings.alwaysProbeNewest = DEFAULT_SETTINGS.alwaysProbeNewest;
      }
      // Migrate legacy gemini-helium default to the user's script model list
      const validModels = Array.isArray(mergedSettings.geminiModels)
        ? mergedSettings.geminiModels.filter((m) => SCRIPT_GEMINI_MODELS.includes(m))
        : [];
      mergedSettings.geminiModels =
        validModels.length > 0 && !mergedSettings.geminiModels.includes("gemini-helium")
          ? validModels
          : [...SCRIPT_GEMINI_MODELS];

      cachedStore = {
        reels: Array.isArray(parsed.reels) ? parsed.reels : [],
        processedComments: Array.isArray(parsed.processedComments) ? parsed.processedComments : [],
        deltaState: parsed.deltaState && typeof parsed.deltaState === "object" ? parsed.deltaState : {},
        runs: Array.isArray(parsed.runs) ? parsed.runs : [],
        settings: mergedSettings,
        meta: {
          lastRunAt: parsed.meta?.lastRunAt ?? null,
          lastRunFinishedAt: parsed.meta?.lastRunFinishedAt ?? null,
          igLastRunAt: parsed.meta?.igLastRunAt ?? null,
          igLastRunFinishedAt: parsed.meta?.igLastRunFinishedAt ?? null,
          lastViewsSyncAt: parsed.meta?.lastViewsSyncAt ?? null,
          igLastViewsSyncAt: parsed.meta?.igLastViewsSyncAt ?? null,
          lastCleanupAt: parsed.meta?.lastCleanupAt ?? null,
          olderReelsScanCursor: Number(parsed.meta?.olderReelsScanCursor || 0),
          igOlderReelsScanCursor: Number(parsed.meta?.igOlderReelsScanCursor || 0),
          igInitialSyncCompleted: Boolean(parsed.meta?.igInitialSyncCompleted),
        },
      };
      return cachedStore;
    } catch {
      // Fall back to fresh seed if file is corrupted
    }
  }
  cachedStore = buildSeedData();
  saveStore(cachedStore);
  return cachedStore;
}

export function saveStore(store: StoreData): void {
  ensureDir();
  cachedStore = store;
  const tmpPath = path.resolve(DATA_DIR, `store.json.tmp.${process.pid}`);
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), "utf-8");
  fs.renameSync(tmpPath, STORE_PATH);
}

export interface CleanupStats {
  removedDuplicateReels: number;
  removedLinkedPlaceholders: number;
  removedReelTemplates: number;
  removedCommentDuplicates: number;
  reactivatedReels: number;
}

function commentVerdictRank(verdict: string): number {
  const v = String(verdict || "").trim().toUpperCase();
  if (v.startsWith("CORRECT") || v.startsWith("WRONG")) return 5;
  if (v === "ALREADY_REPLIED" || v === "SKIPPED_ADMIN") return 4;
  if (v === "IGNORED" || v === "IGNORE") return 3;
  if (v === "PENDING") return 2;
  if (v === "REPLY_ERROR" || v === "INACTIVE_REEL") return 1;
  return 0;
}

function mergeUniqueStrings(base: string[], extra: string[], maxLen?: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...base, ...extra]) {
    const clean = String(raw || "").trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (maxLen && out.length >= maxLen) break;
  }
  return out;
}

export function reactivateReadyReels(
  store: StoreData,
  persist = true,
): { reactivated: number; remainingPaused: number } {
  let reactivated = 0;
  let remainingPaused = 0;
  const nowIso = new Date().toISOString();

  for (const reel of store.reels) {
    if (reel.active || isAutoSyncPlaceholder(reel.mediaId)) continue;
    const isGenericFb =
      reel.source === "FACEBOOK_SYNC" &&
      isGenericFallbackTemplates(reel.correctOption, reel.correctReplies);
    if (shouldAutoReactivateReel(reel) && !isGenericFb) {
      reel.active = true;
      reel.pauseReason = undefined;
      reel.updatedAt = nowIso;
      reactivated++;
    } else {
      remainingPaused++;
    }
  }

  if (persist && reactivated > 0) {
    saveStore(store);
  }
  return { reactivated, remainingPaused };
}

export function removeSeedTestCommentsNotInCatalog(store: StoreData, persist = true): number {
  const before = store.processedComments.length;
  store.processedComments = store.processedComments.filter(
    (c) => !isSeedTestCommentNotInCatalog(c, store.reels),
  );
  const removed = before - store.processedComments.length;
  if (persist && removed > 0) {
    saveStore(store);
  }
  return removed;
}

export function cleanDuplicateData(store: StoreData, persist = true): CleanupStats {
  let removedDuplicateReels = 0;
  let removedLinkedPlaceholders = 0;
  let removedReelTemplates = 0;
  let reactivatedReels = 0;

  // 1. Deduplicate live Reels by normalized mediaId & keep distinct AUTO_SYNC placeholders
  const liveById = new Map<string, ReelRecord>();
  const dedupedReels: ReelRecord[] = [];
  const liveTitleKeys = new Set<string>();
  const liveByNormTitle = new Map<string, ReelRecord>();

  for (const reel of store.reels) {
    const cleanId = String(reel.mediaId || "").trim();
    if (!cleanId) {
      removedDuplicateReels++;
      continue;
    }
    reel.mediaId = cleanId;

    if (!isAutoSyncPlaceholder(cleanId)) {
      const existing = liveById.get(cleanId);
      if (!existing) {
        liveById.set(cleanId, reel);
        dedupedReels.push(reel);
      } else {
        removedDuplicateReels++;
        const existingGeneric =
          existing.source === "FACEBOOK_SYNC" &&
          isGenericFallbackTemplates(existing.correctOption, existing.correctReplies);
        const incomingGeneric =
          reel.source === "FACEBOOK_SYNC" &&
          isGenericFallbackTemplates(reel.correctOption, reel.correctReplies);

        // Prefer non-generic table data over auto-discovered fallback templates
        if (existingGeneric && !incomingGeneric) {
          existing.title = reel.title || existing.title;
          existing.correctOption = reel.correctOption;
          existing.correctReplies = mergeUniqueStrings(reel.correctReplies, [], 10);
          existing.wrongReplies = mergeUniqueStrings(reel.wrongReplies, [], 10);
          existing.correctKeywords = mergeUniqueStrings(reel.correctKeywords, existing.correctKeywords);
          existing.wrongKeywords = mergeUniqueStrings(reel.wrongKeywords, existing.wrongKeywords);
          existing.source = reel.source || existing.source;
          existing.active = reel.active;
          existing.manuallyPaused = reel.manuallyPaused;
          existing.pauseReason = reel.pauseReason;
        } else {
          existing.correctReplies = mergeUniqueStrings(existing.correctReplies, reel.correctReplies, 10);
          existing.wrongReplies = mergeUniqueStrings(existing.wrongReplies, reel.wrongReplies, 10);
          existing.correctKeywords = mergeUniqueStrings(existing.correctKeywords, reel.correctKeywords);
          existing.wrongKeywords = mergeUniqueStrings(existing.wrongKeywords, reel.wrongKeywords);
          if (!existing.manuallyPaused && !reel.manuallyPaused && (existing.active || reel.active)) {
            existing.active = true;
            existing.pauseReason = undefined;
          }
        }
        if (existing.views === null && reel.views !== null) {
          existing.views = reel.views;
        }
        mergeInstagramLinkFields(existing, reel);
      }

      const normTitle = normalizeAlnum(reel.title).slice(0, 80);
      if (normTitle.length >= 16) {
        liveTitleKeys.add(normTitle);
        if (!liveByNormTitle.has(normTitle)) {
          liveByNormTitle.set(normTitle, existing || reel);
        }
      }
    } else {
      dedupedReels.push(reel);
    }
  }

  // 2. Remove stale AUTO_SYNC placeholders already linked to an active live Reel with the same exact title
  //    while transferring any Instagram link metadata (igMediaId, etc.) to the live Facebook Reel!
  const placeholderSeen = new Set<string>();
  const finalReels: ReelRecord[] = [];
  for (const reel of dedupedReels) {
    if (isAutoSyncPlaceholder(reel.mediaId)) {
      const normTitle = normalizeAlnum(reel.title).slice(0, 80);
      if (normTitle.length >= 16 && liveTitleKeys.has(normTitle)) {
        const liveMatch = liveByNormTitle.get(normTitle);
        if (liveMatch) {
          mergeInstagramLinkFields(liveMatch, reel);
        }
        removedLinkedPlaceholders++;
        continue;
      }
      const pKey = `${reel.mediaId}||${normTitle}`;
      if (placeholderSeen.has(pKey)) {
        removedDuplicateReels++;
        continue;
      }
      placeholderSeen.add(pKey);
    }

    if (reel.correctReplies.length > 10) {
      removedReelTemplates += reel.correctReplies.length - 10;
      reel.correctReplies = reel.correctReplies.slice(0, 10);
    }
    if (reel.wrongReplies.length > 10) {
      removedReelTemplates += reel.wrongReplies.length - 10;
      reel.wrongReplies = reel.wrongReplies.slice(0, 10);
    }

    // 3. Auto-reactivate paused live Reels that already have complete quiz data and were NOT manually paused
    if (shouldAutoReactivateReel(reel)) {
      reel.active = true;
      reel.pauseReason = undefined;
      reel.updatedAt = new Date().toISOString();
      reactivatedReels++;
    }

    finalReels.push(reel);
  }
  store.reels = finalReels;

  // 4. Deduplicate comments by commentId, keeping the most progressed verdict
  const bestByCommentId = new Map<string, ProcessedCommentRecord>();
  const orderedIds: string[] = [];
  let removedCommentDuplicates = 0;

  for (const c of store.processedComments) {
    const cid = String(c.commentId || "").trim();
    if (!cid) {
      removedCommentDuplicates++;
      continue;
    }
    c.commentId = cid;
    const prev = bestByCommentId.get(cid);
    if (!prev) {
      bestByCommentId.set(cid, c);
      orderedIds.push(cid);
    } else {
      removedCommentDuplicates++;
      if (commentVerdictRank(c.verdict) > commentVerdictRank(prev.verdict)) {
        bestByCommentId.set(cid, c);
      }
    }
  }
  store.processedComments = orderedIds.map((id) => bestByCommentId.get(id)!);
  removedCommentDuplicates += removeSeedTestCommentsNotInCatalog(store, false);
  store.meta.lastCleanupAt = new Date().toISOString();
  if (persist) {
    saveStore(store);
  }

  return {
    removedDuplicateReels,
    removedLinkedPlaceholders,
    removedReelTemplates,
    removedCommentDuplicates,
    reactivatedReels,
  };
}
