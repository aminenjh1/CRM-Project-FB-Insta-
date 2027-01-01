/**
 * Pure QuizLab Défi comment evaluation, normalization, template builders,
 * and ID helpers ported directly from Google Apps Script v5.6 Delta.
 */

export const SAMPLE_SEED_MEDIA_IDS = new Set([
  "1402910556233593_122198841021",
  "1402910556233593_122198840890",
  "1402910556233593_122198840512",
  "1402910556233593_122198840104",
  "1402910556233593_122198839780",
  "1402910556233593_122198839240",
  "1402910556233593_122198838910",
  "1402910556233593_122198838402",
  "1402910556233593_122198837885",
  "1402910556233593_122198837300",
]);

export function isDemoSeedMediaId(mediaId: string | null | undefined): boolean {
  return SAMPLE_SEED_MEDIA_IDS.has(String(mediaId || "").trim());
}

export function isAutoSyncPlaceholder(mediaId: string | null | undefined): boolean {
  const s = String(mediaId || "").trim().toUpperCase();
  return !s || s.startsWith("AUTO_SYNC") || !/^\d+_\d+$/.test(s);
}

export function getMediaSuffix(fullId: string | null | undefined): string {
  const s = String(fullId || "").trim();
  const idx = s.indexOf("_");
  return idx !== -1 ? s.substring(idx + 1) : s;
}

export function normalizeText(str: string | null | undefined): string {
  return String(str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u2018\u2019\u02bc`´']/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeAlnum(str: string | null | undefined): string {
  return normalizeText(str)
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseKeywords(cellValue: string | string[] | null | undefined): string[] {
  if (!cellValue) return [];
  if (Array.isArray(cellValue)) {
    return cellValue.map((k) => normalizeText(k)).filter(Boolean);
  }
  return String(cellValue)
    .split(",")
    .map((k) => normalizeText(k))
    .filter(Boolean);
}

export function letterToNum(letter: string): string {
  const map: Record<string, string> = { A: "1", B: "2", C: "3", D: "4" };
  return map[String(letter || "").toUpperCase()] || "2";
}

export function levenshteinDistance(a: string, b: string): number {
  if (a.length < b.length) return levenshteinDistance(b, a);
  if (b.length === 0) return a.length;
  let prevRow = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 0; i < a.length; i++) {
    const currRow = [i + 1];
    for (let j = 0; j < b.length; j++) {
      const ins = prevRow[j + 1] + 1;
      const del = currRow[j] + 1;
      const sub = prevRow[j] + (a[i] !== b[j] ? 1 : 0);
      currRow.push(Math.min(ins, del, sub));
    }
    prevRow = currRow;
  }
  return prevRow[b.length];
}

export function extractOptionLetters(normComment: string): Set<string> {
  const numMap: Record<string, string> = {
    "1": "A",
    "2": "B",
    "3": "C",
    "4": "D",
    un: "A",
    une: "A",
    deux: "B",
    trois: "C",
    quatre: "D",
  };
  const detected = new Set<string>();

  const s = normComment
    .replace(/\b(?:qu|[cdjlmnst])'([a-z0-9]+)/g, "$1")
    .replace(/\bc\s+(?:est\w*|etait\w*|etais\w*)\b/g, " ")
    .replace(/\bd\s+(?:accord|apres|ailleurs|abord|habitude|ou|un|une)\b/g, " ")
    .replace(/\b4\s*807\b/g, " ");

  const justAlnum = s.replace(/[^a-z0-9]+/g, " ").trim();
  if (["a", "b", "c", "d"].includes(justAlnum)) {
    detected.add(justAlnum.toUpperCase());
    return detected;
  }
  if (numMap[justAlnum]) {
    detected.add(numMap[justAlnum]);
    return detected;
  }

  const explicitPatterns = [
    /\b(?:reponse|rep|option|choix|lettre|numero|num)\s*:?\s*([abcd1234]|un|deux|trois|quatre)\b/g,
    /\b(?:la|le)\s+([abcd1234])\b/g,
    /\b(?:c'est|c\s+est|je\s+dis|je\s+dirais|je\s+pense|je\s+choisis|pour\s+moi)\s+(?:la\s+|le\s+|l'option\s+|la\s+reponse\s+)?([abcd1234])\b/g,
    /(?:^|\s)\(([abcd1234])\)(?=$|\s|[.,!?])/g,
    /(?:^|\s)([abcd1234])\s*[\)\-\:\.](?=\s|$|[a-z])/g,
  ];

  for (const pat of explicitPatterns) {
    let m: RegExpExecArray | null;
    while ((m = pat.exec(normComment)) !== null) {
      const val = m[1].toLowerCase();
      detected.add(numMap[val] || val.toUpperCase());
    }
  }
  if (detected.size > 0) return detected;

  const tokens = s.match(/[a-z0-9]+/g) || [];
  tokens.forEach((tok, idx) => {
    if (["b", "c", "d"].includes(tok)) {
      detected.add(tok.toUpperCase());
    } else if (tok === "a" && (idx === 0 || idx === tokens.length - 1 || tokens.length <= 3)) {
      detected.add("A");
    }
  });
  if (detected.size > 0) return detected;

  if (tokens.length <= 3) {
    tokens.forEach((tok) => {
      if (["1", "2", "3", "4", "deux", "trois", "quatre"].includes(tok)) {
        detected.add(numMap[tok]);
      }
    });
  }

  return detected;
}

export function hasKeywordOrFuzzy(normComment: string, kwList: string[]): boolean {
  const cleaned = normComment
    .replace(/\b(?:c'est\w*|c\s+est\w*|c'etait\w*|d'accord|d'apres)\b/g, " ")
    .replace(/\b[cdjlmnst]'([a-z0-9])/g, "$1")
    .replace(/\bqu'([a-z0-9])/g, "$1");

  const commentWords = cleaned.match(/[a-z0-9+=]+/g) || [];
  const cleanJoined = commentWords.join(" ");

  for (const rawKw of kwList) {
    const normKw = normalizeText(rawKw).replace(/\b[cdjlmnst]'([a-z0-9])/g, "$1");
    const kwWords = normKw.match(/[a-z0-9+=]+/g) || [];
    if (kwWords.length === 0) continue;

    const kwPhrase = kwWords.join(" ");
    const escaped = kwPhrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const exactRegex = new RegExp(`(?:^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`);
    if (exactRegex.test(cleanJoined)) return true;

    if (kwWords.length === 1) {
      const target = kwWords[0];
      if (target.length >= 5) {
        const maxDist = target.length >= 8 ? 2 : 1;
        for (const w of commentWords) {
          if (w.length >= 4 && Math.abs(w.length - target.length) <= maxDist) {
            if (levenshteinDistance(w, target) <= maxDist) return true;
          }
        }
      }
    }
  }
  return false;
}

export function evaluateUserComment(
  message: string,
  correctLetter: string,
  correctKeywords: string[],
  wrongKeywords: string[],
): "CORRECT" | "WRONG" | "IGNORE" {
  const norm = normalizeText(message);
  if (!norm) return "IGNORE";

  const singleTokens = new Set(["a", "b", "c", "d", "1", "2", "3", "4", "un", "deux", "trois", "quatre"]);
  const rawWrongSet = new Set(wrongKeywords);
  const rawCorrectSet = new Set(correctKeywords);
  const filteredCorrectKws = correctKeywords.filter((k) => !singleTokens.has(k) && !rawWrongSet.has(k));
  const filteredWrongKws = wrongKeywords.filter((k) => !singleTokens.has(k) && !rawCorrectSet.has(k));

  const matchedCorrectKw = hasKeywordOrFuzzy(norm, filteredCorrectKws);
  const matchedWrongKw = hasKeywordOrFuzzy(norm, filteredWrongKws);

  if (matchedCorrectKw && !matchedWrongKw) return "CORRECT";
  if (matchedWrongKw && !matchedCorrectKw) return "WRONG";

  const detectedLetters = extractOptionLetters(norm);
  if (detectedLetters.size === 1) {
    const chosen = Array.from(detectedLetters)[0];
    return chosen === correctLetter.toUpperCase() ? "CORRECT" : "WRONG";
  }

  return "IGNORE";
}

export function evaluateUserCommentDetailed(
  message: string,
  correctLetter: string,
  correctKeywords: string[],
  wrongKeywords: string[],
): {
  verdict: "CORRECT" | "WRONG" | "IGNORE";
  normalized: string;
  detectedLetters: string[];
  matchedCorrectKeyword: boolean;
  matchedWrongKeyword: boolean;
  reason: string;
} {
  const normalized = normalizeText(message);
  if (!normalized) {
    return {
      verdict: "IGNORE",
      normalized: "",
      detectedLetters: [],
      matchedCorrectKeyword: false,
      matchedWrongKeyword: false,
      reason: "Empty comment",
    };
  }

  const singleTokens = new Set(["a", "b", "c", "d", "1", "2", "3", "4", "un", "deux", "trois", "quatre"]);
  const rawWrongSet = new Set(wrongKeywords);
  const rawCorrectSet = new Set(correctKeywords);
  const filteredCorrectKws = correctKeywords.filter((k) => !singleTokens.has(k) && !rawWrongSet.has(k));
  const filteredWrongKws = wrongKeywords.filter((k) => !singleTokens.has(k) && !rawCorrectSet.has(k));

  const matchedCorrectKeyword = hasKeywordOrFuzzy(normalized, filteredCorrectKws);
  const matchedWrongKeyword = hasKeywordOrFuzzy(normalized, filteredWrongKws);
  const detectedLetters = Array.from(extractOptionLetters(normalized));

  if (matchedCorrectKeyword && !matchedWrongKeyword) {
    return {
      verdict: "CORRECT",
      normalized,
      detectedLetters,
      matchedCorrectKeyword,
      matchedWrongKeyword,
      reason: "Matched correct option keyword (exact or fuzzy)",
    };
  }
  if (matchedWrongKeyword && !matchedCorrectKeyword) {
    return {
      verdict: "WRONG",
      normalized,
      detectedLetters,
      matchedCorrectKeyword,
      matchedWrongKeyword,
      reason: "Matched wrong option keyword (exact or fuzzy)",
    };
  }
  if (detectedLetters.length === 1) {
    const chosen = detectedLetters[0];
    const isCorrect = chosen === correctLetter.toUpperCase();
    return {
      verdict: isCorrect ? "CORRECT" : "WRONG",
      normalized,
      detectedLetters,
      matchedCorrectKeyword,
      matchedWrongKeyword,
      reason: isCorrect
        ? `Detected option letter ${chosen} matches official answer ${correctLetter}`
        : `Detected option letter ${chosen} differs from official answer ${correctLetter}`,
    };
  }

  return {
    verdict: "IGNORE",
    normalized,
    detectedLetters,
    matchedCorrectKeyword,
    matchedWrongKeyword,
    reason:
      detectedLetters.length > 1
        ? `Ambiguous multiple letters detected (${detectedLetters.join(", ")})`
        : "No definitive quiz option keyword or letter found (candidate for AI evaluation)",
  };
}

export function extractKeywordsFromCaption(caption: string): string[] {
  const stopTags = new Set([
    "quizlabdefi",
    "quiz",
    "quizz",
    "histoire",
    "histoireeuropeenne",
    "culture",
    "culturegenerale",
    "geographie",
    "science",
    "sciences",
    "defi",
    "reels",
    "reel",
    "france",
    "francais",
    "francaise",
    "europe",
    "savoir",
    "connaissance",
    "question",
    "apprendre",
    "enigme",
    "logique",
    "cinema",
    "sport",
  ]);
  const hashtags = String(caption || "").match(/#([a-zA-Z0-9_\u00C0-\u017F]+)/g) || [];
  const results: string[] = [];
  for (const rawTag of hashtags) {
    const clean = rawTag.substring(1);
    const normSingle = normalizeText(clean);
    if (stopTags.has(normSingle) || normSingle.length < 4) continue;
    const spaced = clean.replace(/([a-z\u00E0-\u00FF])([A-Z\u00C0-\u00DF])/g, "$1 $2");
    const normSpaced = normalizeText(spaced);
    if (normSpaced && !stopTags.has(normSpaced) && !results.includes(normSpaced)) {
      results.push(normSpaced);
    }
  }
  return results;
}

export function buildCorrectTemplates(letter: string): string[] {
  return [
    `Exactement ! C'est bien la bonne réponse (${letter}). Bravo pour votre culture générale !`,
    `Bonne réponse ! Vous avez trouvé la réponse exacte (${letter}) sans hésiter.`,
    `Tout à fait ! C'est un sans-faute sur cette question, bien joué !`,
    `Bien vu ! Excellente réponse (${letter}), votre culture générale est au top.`,
    `C'est la bonne réponse ! Bravo d'avoir relevé le défi avec succès.`,
    `Exact ! Vous avez parfaitement identifié la bonne option (${letter}).`,
    `Bonne réponse ! Merci pour votre participation et bravo pour ce sans-faute.`,
    `Vous avez trouvé ! Excellente maîtrise du sujet, félicitations !`,
    `Très juste ! C'était bien la réponse ${letter}, bravo à vous !`,
    `Bien joué ! Encore un défi relevé avec brio sur QuizLab Défi !`,
  ];
}

export function buildWrongTemplates(letter: string): string[] {
  return [
    `Pas cette fois ! La bonne réponse était la ${letter}. Merci d'avoir tenté le défi !`,
    `La réponse attendue était la ${letter}. Une petite hésitation, mais vous ferez mieux au prochain quiz !`,
    `Pas exactement ! Ici, il fallait choisir l'option ${letter}. Bien tenté !`,
    `Ce n'est pas la bonne réponse. La bonne option était la ${letter}, à très vite pour le prochain Reel !`,
    `Une petite erreur sur cette question : la réponse correcte est la ${letter}.`,
    `Pas tout à fait ! La bonne réponse est l'option ${letter}. Continuez à tester vos connaissances !`,
    `La bonne réponse était la ${letter}. Merci pour votre participation à ce défi !`,
    `Bien tenté, mais la réponse exacte était la ${letter}. Relève le prochain défi sur la page !`,
    `Pas cette fois. C'est l'option ${letter} qu'il fallait trouver aujourd'hui !`,
    `Une confusion possible sur cette question, mais la bonne réponse est bien la ${letter} !`,
  ];
}

export function sortReelIdsNewestFirst(ids: string[]): string[] {
  return [...ids].sort((a, b) => {
    const numA = BigInt((a.split("_")[1] || "0").replace(/\D/g, "") || "0");
    const numB = BigInt((b.split("_")[1] || "0").replace(/\D/g, "") || "0");
    return numB > numA ? 1 : numB < numA ? -1 : 0;
  });
}

function extractNumericSuffixBigInt(id: string | null | undefined): bigint {
  const s = String(id || "").trim();
  if (!s) return 0n;
  const parts = s.split("_");
  const tail = parts[parts.length - 1] || s;
  const digits = tail.replace(/\D/g, "");
  if (!digits) return 0n;
  try {
    return BigInt(digits);
  } catch {
    return 0n;
  }
}

function extractLeadingNumericBigInt(id: string | null | undefined): bigint {
  const s = String(id || "").trim();
  if (!s || !s.includes("_")) return 0n;
  const head = s.split("_")[0] || "";
  const digits = head.replace(/\D/g, "");
  if (!digits) return 0n;
  try {
    return BigInt(digits);
  } catch {
    return 0n;
  }
}

export function normalizeCommentTimestamp(
  rawTime: string | null | undefined,
  fallbackIso: string,
): string {
  const raw = String(rawTime || "").trim();
  if (!raw) return fallbackIso;
  const parsed = Date.parse(raw);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toISOString();
  }
  return fallbackIso;
}

export function isSeedTestCommentNotInCatalog(
  comment: { commentId: string; mediaId: string; platform?: string },
  reels: Array<{ mediaId: string; igMediaId?: string }>,
): boolean {
  const cid = String(comment.commentId || "").trim();
  const mid = String(comment.mediaId || "").trim();
  const isSeedTest = isDemoSeedMediaId(mid) || /^c_90\d+$/i.test(cid);
  if (!isSeedTest) return false;

  const isIg = comment.platform === "INSTAGRAM";
  for (const r of reels) {
    if (isIg) {
      if (r.igMediaId && r.igMediaId.trim() === mid) return false;
    } else if (!isAutoSyncPlaceholder(r.mediaId) && r.mediaId.trim() === mid) {
      return false;
    }
  }
  return true;
}

export function sortReelsNewestFirst<T extends { mediaId: string; updatedAt?: string }>(reels: T[]): T[] {
  return [...reels].sort((a, b) => {
    const aPlaceholder = isAutoSyncPlaceholder(a.mediaId);
    const bPlaceholder = isAutoSyncPlaceholder(b.mediaId);
    if (aPlaceholder !== bPlaceholder) {
      return aPlaceholder ? -1 : 1; // Unlinked newest placeholders appear first
    }
    const idA = extractNumericSuffixBigInt(a.mediaId);
    const idB = extractNumericSuffixBigInt(b.mediaId);
    if (idA !== idB) {
      return idB > idA ? 1 : -1;
    }
    const tA = a.updatedAt ? Date.parse(a.updatedAt) : 0;
    const tB = b.updatedAt ? Date.parse(b.updatedAt) : 0;
    if (Number.isFinite(tA) && Number.isFinite(tB) && tA !== tB) {
      return tB - tA;
    }
    return b.mediaId.localeCompare(a.mediaId);
  });
}

export function sortCommentsNewestFirst<
  T extends { commentId: string; mediaId?: string; timestamp?: string },
>(comments: T[]): T[] {
  return [...comments].sort((a, b) => {
    const tA = a.timestamp ? Date.parse(a.timestamp) : NaN;
    const tB = b.timestamp ? Date.parse(b.timestamp) : NaN;
    const validA = Number.isFinite(tA);
    const validB = Number.isFinite(tB);
    if (validA && validB && tA !== tB) {
      return tB - tA;
    }
    if (validA !== validB) {
      return validA ? -1 : 1;
    }
    const postA =
      extractLeadingNumericBigInt(a.commentId) || extractNumericSuffixBigInt(a.mediaId);
    const postB =
      extractLeadingNumericBigInt(b.commentId) || extractNumericSuffixBigInt(b.mediaId);
    if (postA !== postB) {
      return postB > postA ? 1 : -1;
    }
    const idA = extractNumericSuffixBigInt(a.commentId);
    const idB = extractNumericSuffixBigInt(b.commentId);
    if (idA !== idB) {
      return idB > idA ? 1 : -1;
    }
    return b.commentId.localeCompare(a.commentId);
  });
}

export function extractInsightMetricValue(
  insightsJson: { data?: Array<{ name?: string; values?: Array<{ value?: unknown }> }> } | null,
  priorityMetrics: string[],
): number | null {
  if (!insightsJson || !Array.isArray(insightsJson.data) || insightsJson.data.length === 0) {
    return null;
  }

  const byName: Record<string, number> = {};
  for (const metricObj of insightsJson.data) {
    if (!metricObj?.name || !Array.isArray(metricObj.values) || metricObj.values.length === 0) {
      continue;
    }
    const latest = metricObj.values[metricObj.values.length - 1];
    if (latest && typeof latest.value === "number" && !Number.isNaN(latest.value)) {
      byName[metricObj.name] = latest.value;
    } else if (latest && latest.value && typeof latest.value === "object") {
      const nums = Object.values(latest.value as Record<string, unknown>)
        .map((v) => Number(v))
        .filter((v) => !Number.isNaN(v));
      if (nums.length > 0) {
        byName[metricObj.name] = nums.reduce((sum, v) => sum + v, 0);
      }
    }
  }

  for (const name of priorityMetrics) {
    if (byName[name] !== undefined) return byName[name];
  }
  const fallbackKeys = Object.keys(byName);
  return fallbackKeys.length > 0 ? byName[fallbackKeys[0]] : null;
}

export function sanitizeSpreadsheetCell(value: string | number | null | undefined): string | number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : "";
  }
  // Remove XML 1.0 illegal control characters and unpaired UTF-16 surrogates so Excel never rejects the sheet XML
  const cleaned = String(value ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");
  // Prevent formula injection when opening exported workbooks in Excel
  const safe = /^[=+\-@\t\r]/.test(cleaned) ? `'${cleaned}` : cleaned;
  return safe.length > 32767 ? safe.slice(0, 32767) : safe;
}

/**
 * Returns the next strict clock-aligned timestamp strictly after referenceMs.
 * For example, with intervalMinutes = 30:
 *   09:00:00 -> 09:30:00
 *   09:02:14 -> 09:30:00
 *   09:30:00 -> 10:00:00
 *   23:45:00 -> 00:00:00 (next day)
 */
export function computeNextRunTimestamp(referenceMs: number, intervalMinutes: number): number {
  return computeNextOffsetRunTimestamp(referenceMs, intervalMinutes, 0);
}

/**
 * Returns the next clock-aligned timestamp strictly after referenceMs shifted by `offsetMinutes`.
 * For example, with intervalMinutes = 30 and offsetMinutes = 15 (Instagram):
 *   10:00:00 -> 10:15:00
 *   10:15:00 -> 10:45:00
 *   10:45:00 -> 11:15:00
 *   23:50:00 -> 00:15:00 (next day)
 */
export function computeNextOffsetRunTimestamp(
  referenceMs: number,
  intervalMinutes: number,
  offsetMinutes = 0,
): number {
  const safeMinutes = Math.max(1, Math.min(1440, Math.round(intervalMinutes)));
  const safeOffset = ((Math.round(offsetMinutes) % safeMinutes) + safeMinutes) % safeMinutes;
  const stepMs = safeMinutes * 60 * 1000;
  const offsetMs = safeOffset * 60 * 1000;
  return (Math.floor((referenceMs - offsetMs) / stepMs) + 1) * stepMs + offsetMs;
}

/**
 * Returns the next `count` clock-aligned run timestamps starting after referenceMs.
 */
export function getUpcomingClockSlots(
  referenceMs: number,
  intervalMinutes: number,
  count = 3,
  offsetMinutes = 0,
): number[] {
  const slots: number[] = [];
  let cursor = referenceMs;
  const safeCount = Math.max(1, Math.min(12, Math.round(count)));
  for (let i = 0; i < safeCount; i++) {
    const next = computeNextOffsetRunTimestamp(cursor, intervalMinutes, offsetMinutes);
    slots.push(next);
    cursor = next;
  }
  return slots;
}

export function selectReelsToProbe(
  sortedLiveIds: string[],
  maxDeltaProbePerCycle: number,
  alwaysProbeNewest: number,
  currentCursor: number,
): { reelsToProbe: string[]; nextCursor: number } {
  if (maxDeltaProbePerCycle <= 0 || sortedLiveIds.length <= maxDeltaProbePerCycle) {
    return { reelsToProbe: sortedLiveIds, nextCursor: 0 };
  }
  const newestCount = Math.min(Math.max(0, alwaysProbeNewest), maxDeltaProbePerCycle);
  const alwaysProbe = sortedLiveIds.slice(0, newestCount);
  const remainingBudget = Math.max(0, maxDeltaProbePerCycle - newestCount);
  if (remainingBudget === 0) {
    return { reelsToProbe: alwaysProbe, nextCursor: 0 };
  }
  const archivePool = sortedLiveIds.slice(newestCount);
  if (archivePool.length === 0) {
    return { reelsToProbe: alwaysProbe, nextCursor: 0 };
  }
  const rotateCount = remainingBudget;
  let cursor = Number(currentCursor || 0);
  if (Number.isNaN(cursor) || cursor < 0 || cursor >= archivePool.length) cursor = 0;
  const archiveSlice = archivePool.slice(cursor, cursor + rotateCount);
  const nextCursor = cursor + rotateCount >= archivePool.length ? 0 : cursor + rotateCount;
  return {
    reelsToProbe: alwaysProbe.concat(archiveSlice),
    nextCursor,
  };
}

const MATCH_STOP_WORDS = new Set([
  "dans",
  "pour",
  "avec",
  "plus",
  "vous",
  "nous",
  "elle",
  "elles",
  "sont",
  "fait",
  "etre",
  "avoir",
  "cette",
  "tout",
  "tous",
  "sans",
  "mais",
  "quel",
  "quelle",
  "quels",
  "quelles",
  "question",
  "options",
  "option",
  "reponse",
  "quiz",
  "quizz",
  "defi",
  "reel",
  "reels",
  "savez",
  "saurez",
  "souvenez",
  "reconnaissez",
  "trouve",
  "bonne",
  "comment",
  "entre",
  "votre",
  "notre",
  "leurs",
  "chez",
  "vers",
  "bien",
  "tres",
  "aussi",
  "comme",
  "meme",
  "encore",
  "apres",
  "avant",
  "dont",
  "sous",
  "lors",
  "alors",
  "peut",
  "autre",
]);

function extractContentTokens(normText: string): string[] {
  const words = normText.split(" ").filter((w) => w.length >= 4 && !MATCH_STOP_WORDS.has(w));
  return Array.from(new Set(words));
}

function stripHashtags(raw: string): string {
  return String(raw || "").replace(/#[a-zA-Z0-9_\u00C0-\u017F]+/g, " ");
}

export function buildFacebookPostCaption(post: {
  message?: string;
  story?: string;
  attachments?: { data?: Array<{ description?: string; title?: string }> };
}): string {
  const parts: string[] = [];
  const pushUnique = (val?: string) => {
    const clean = String(val || "").trim();
    if (!clean) return;
    if (!parts.some((p) => p === clean || p.includes(clean))) {
      parts.push(clean);
    }
  };
  pushUnique(post.message);
  if (Array.isArray(post.attachments?.data)) {
    for (const att of post.attachments.data) {
      pushUnique(att?.description);
      pushUnique(att?.title);
    }
  }
  pushUnique(post.story);
  return parts.join("\n").trim();
}

export interface ScheduledReelParts {
  fullDescNorm: string;
  hookNorm: string;
  bodyNorm: string;
  questionNorm: string;
  descTokens: string[];
  questionTokens: string[];
  combinedTokens: string[];
}

export function parseScheduledReelParts(title: string): ScheduledReelParts {
  const rawTitle = String(title || "").trim();
  const segments = rawTitle
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);

  const prePipe = segments[0] || rawTitle;
  const dashSplit = prePipe.split(/\s+[—–-]\s+|[—–]/);
  const hookRaw = dashSplit[0]?.trim() || "";
  const bodyRaw = dashSplit.length > 1 ? dashSplit.slice(1).join(" ").trim() : "";

  const qMatch = rawTitle.match(/Question\s*:\s*([^|]+)/i);
  const questionRaw = qMatch ? qMatch[1].trim() : "";

  const fullDescNorm = normalizeAlnum(stripHashtags(prePipe));
  const hookNorm = normalizeAlnum(stripHashtags(hookRaw));
  const bodyNorm = normalizeAlnum(stripHashtags(bodyRaw));
  const questionNorm = normalizeAlnum(stripHashtags(questionRaw));

  const descTokens = extractContentTokens(fullDescNorm);
  const questionTokens = extractContentTokens(questionNorm);
  const combinedTokens = Array.from(new Set([...descTokens, ...questionTokens]));

  return {
    fullDescNorm,
    hookNorm,
    bodyNorm,
    questionNorm,
    descTokens,
    questionTokens,
    combinedTokens,
  };
}

export interface PlaceholderMatchResult<T extends { mediaId: string; title: string }> {
  reel: T;
  score: number;
  reason: string;
  overlapRatio: number;
}

export function matchCatalogReelToCaption<T extends { mediaId: string; title: string }>(
  caption: string,
  candidates: T[],
  alreadyMatchedIds?: Set<string>,
  options?: { placeholdersOnly?: boolean; descriptionOnly?: boolean },
): PlaceholderMatchResult<T> | null {
  const capNorm = normalizeAlnum(stripHashtags(caption));
  if (capNorm.length < 8) return null;

  const capTokenSet = new Set(extractContentTokens(capNorm));
  const placeholdersOnly = Boolean(options?.placeholdersOnly);
  const descriptionOnly = Boolean(options?.descriptionOnly);
  let best: PlaceholderMatchResult<T> | null = null;
  let bestDescLen = 0;

  for (const reel of candidates) {
    if (placeholdersOnly && !isAutoSyncPlaceholder(reel.mediaId)) continue;
    if (alreadyMatchedIds && alreadyMatchedIds.has(reel.mediaId)) continue;

    const parts = parseScheduledReelParts(reel.title);
    const descMatched = parts.descTokens.filter((t) => capTokenSet.has(t)).length;
    const qMatched = parts.questionTokens.filter((t) => capTokenSet.has(t)).length;
    const combinedMatched = parts.combinedTokens.filter((t) => capTokenSet.has(t)).length;

    const descOverlap = parts.descTokens.length > 0 ? descMatched / parts.descTokens.length : 0;
    const qOverlap = parts.questionTokens.length > 0 ? qMatched / parts.questionTokens.length : 0;
    const combinedOverlap =
      parts.combinedTokens.length > 0 ? combinedMatched / parts.combinedTokens.length : 0;

    let score = 0;
    let reason = "";

    if (parts.fullDescNorm.length >= 12 && capNorm === parts.fullDescNorm) {
      score = 100;
      reason = "exact description match";
    } else if (parts.fullDescNorm.length >= 24 && capNorm.includes(parts.fullDescNorm)) {
      score = 100;
      reason = "full description match";
    } else if (
      parts.fullDescNorm.length >= 16 &&
      capNorm.startsWith(parts.fullDescNorm)
    ) {
      score = 96;
      reason = "leading title match";
    } else if (!descriptionOnly && parts.questionNorm.length >= 16 && capNorm.includes(parts.questionNorm)) {
      score = 92;
      reason = "exact question match";
    } else if (parts.bodyNorm.length >= 20 && capNorm.includes(parts.bodyNorm)) {
      score = 90;
      reason = "description body match";
    } else if (
      capNorm.length >= 28 &&
      (parts.fullDescNorm.length >= 28 && parts.fullDescNorm.includes(capNorm))
    ) {
      score = 86;
      reason = "description excerpt match";
    } else if (
      !descriptionOnly &&
      capNorm.length >= 28 &&
      parts.questionNorm.length >= 28 &&
      parts.questionNorm.includes(capNorm)
    ) {
      score = 86;
      reason = "question excerpt match";
    } else if (parts.descTokens.length >= 4 && descMatched >= 4 && descOverlap >= 0.7) {
      score = 68 + Math.round(descOverlap * 22);
      reason = `description similarity (${Math.round(descOverlap * 100)}%)`;
    } else if (!descriptionOnly && combinedMatched >= 6 && combinedOverlap >= 0.55) {
      score = 62 + Math.round(combinedOverlap * 28);
      reason = `description overlap (${combinedMatched} words, ${Math.round(combinedOverlap * 100)}%)`;
    } else if (!descriptionOnly && combinedMatched >= 5 && combinedOverlap >= 0.65) {
      score = 65 + Math.round(combinedOverlap * 25);
      reason = `description overlap (${Math.round(combinedOverlap * 100)}%)`;
    } else if (!descriptionOnly && parts.questionTokens.length >= 4 && qMatched >= 4 && qOverlap >= 0.75) {
      score = 62 + Math.round(qOverlap * 22);
      reason = `question similarity (${Math.round(qOverlap * 100)}%)`;
    } else if (
      parts.hookNorm.length >= 10 &&
      capNorm.includes(parts.hookNorm) &&
      (descMatched >= 3 || (!descriptionOnly && qMatched >= 2))
    ) {
      score = 72;
      reason = "title hook + matching words";
    }

    if (score < 60) continue;

    const tieOverlap = descriptionOnly ? descOverlap : combinedOverlap;
    if (
      !best ||
      score > best.score ||
      (score === best.score && tieOverlap > best.overlapRatio) ||
      (score === best.score &&
        tieOverlap === best.overlapRatio &&
        parts.fullDescNorm.length > bestDescLen)
    ) {
      best = { reel, score, reason, overlapRatio: tieOverlap };
      bestDescLen = parts.fullDescNorm.length;
    }
  }

  return best;
}

export function matchScheduledReelToCaption<T extends { mediaId: string; title: string }>(
  caption: string,
  placeholders: T[],
  alreadyMatchedIds?: Set<string>,
): PlaceholderMatchResult<T> | null {
  return matchCatalogReelToCaption(caption, placeholders, alreadyMatchedIds, {
    placeholdersOnly: true,
  });
}

/**
 * Extracts an explicit official answer letter (A, B, C, or D) from a table cell
 * or a caption/title containing "Réponse : X" / "Bonne réponse : X".
 * Returns null if no unambiguous answer is declared (never guesses "B").
 */
export function extractExplicitCorrectLetter(val: unknown): "A" | "B" | "C" | "D" | null {
  const raw = String(val ?? "").trim();
  if (!raw) return null;

  const norm = normalizeText(raw).toUpperCase();
  if (norm === "A" || norm === "B" || norm === "C" || norm === "D") return norm;

  const numMap: Record<string, "A" | "B" | "C" | "D"> = { "1": "A", "2": "B", "3": "C", "4": "D" };
  if (numMap[norm]) return numMap[norm];

  // e.g. "C) La Garonne", "Option C", "Réponse : C", "Choix C", "Bonne reponse: C"
  const labeled = norm.match(/\b(?:BONNE\s+REPONSE|REPONSE|REP|OPTION|CHOIX|LETTRE)\s*[:\-]?\s*([ABCD1234])\b/);
  if (labeled) {
    const token = labeled[1];
    if (token === "A" || token === "B" || token === "C" || token === "D") return token;
    return numMap[token] || null;
  }

  const leadingLetter = norm.match(/^([ABCD])\s*[)\].:\-]/);
  if (leadingLetter) {
    return leadingLetter[1] as "A" | "B" | "C" | "D";
  }

  return null;
}

/**
 * Extracts an official answer ONLY from explicit declarations inside a title or caption
 * (e.g. "Bonne réponse : C" or "| Réponse : C) La Garonne"), avoiding false matches on
 * prompts like "Choisis l'option A, B, C ou D".
 */
export function extractCaptionDeclaredAnswer(text: unknown): "A" | "B" | "C" | "D" | null {
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  const norm = normalizeText(raw).toUpperCase();
  const explicit = norm.match(/\b(?:BONNE\s+REPONSE|REPONSE(?:\s+OFFICIELLE|\s+EXACTE|\s+CORRECTE)?)\s*[:\-]\s*([ABCD])(?=$|[\s)|.,!?;])/);
  return explicit ? (explicit[1] as "A" | "B" | "C" | "D") : null;
}

/**
 * Returns true if a generated reply explicitly claims a different option letter
 * (A/B/C/D) is the correct answer than the table's official `correctOption`.
 */
export function doesReplyContradictOption(reply: string, correctOption: string): boolean {
  const official = String(correctOption || "").trim().toUpperCase();
  if (!["A", "B", "C", "D"].includes(official)) return false;

  const norm = normalizeText(reply);
  if (!norm) return false;

  const claimedPatterns = [
    /\b(?:la\s+)?(?:bonne|vraie|exacte)\s+(?:reponse|option)\s+(?:est|etait|reste)\s+(?:bien\s+)?(?:la\s+|le\s+|l'option\s+|option\s+)?([abcd])\b/g,
    /\breponse\s+(?:attendue|exacte|correcte|juste|officielle)\s+(?:est|etait|reste)\s+(?:bien\s+)?(?:la\s+|le\s+|l'option\s+|option\s+)?([abcd])\b/g,
    /\b(?:la\s+)?solution\s+(?:est|etait)\s+(?:bien\s+)?(?:la\s+|l'option\s+|option\s+)?([abcd])\b/g,
    /\b(?:le\s+)?bon\s+choix\s+(?:est|etait)\s+(?:bien\s+)?(?:le\s+|la\s+|l'option\s+|option\s+)?([abcd])\b/g,
    /\bil\s+fallait\s+(?:choisir|repondre|cocher|retenir|trouver)\s+(?:la\s+|le\s+|l'option\s+|option\s+)?([abcd])\b/g,
    /\bc'(?:est|etait)\s+bien\s+(?:la\s+|l'option\s+|option\s+|la\s+reponse\s+)?([abcd])\b/g,
    /\bc'(?:est|etait)\s+(?:la\s+|l'option\s+|option\s+|la\s+reponse\s+)?([abcd])\s+(?:la\s+bonne|qu'il\s+fallait|[!.])/g,
    /\b(?:la\s+|l'option\s+|option\s+)([abcd])\s+(?:est|etait)\s+(?:bien\s+)?(?:la\s+)?(?:bonne|vraie|exacte|correcte|juste)\b/g,
    /\b(?:c'est|c\s+est|c'etait)\s+(?:bien\s+)?l'option\s+([abcd])\b/g,
  ];

  for (const pat of claimedPatterns) {
    let m: RegExpExecArray | null;
    while ((m = pat.exec(norm)) !== null) {
      const claimed = m[1].toUpperCase();
      if (claimed !== official) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Resolves the final verdict, reply text, and source ("AI" | "SHEET") strictly
 * grounded in the table's official `correctOption`, `correctReplies`, and `wrongReplies`.
 */
export function resolveVerifiedReply(params: {
  deterministicVerdict: "CORRECT" | "WRONG" | "IGNORE";
  correctOption: string;
  correctReplies: string[];
  wrongReplies: string[];
  aiResult?: { verdict?: "CORRECT" | "WRONG" | "IGNORE"; reply?: string } | null;
  pickIndex?: number;
}): {
  verdict: "CORRECT" | "WRONG" | "IGNORE";
  replyText: string;
  source: "AI" | "SHEET";
  rejectedAiReason: string | null;
} {
  const {
    deterministicVerdict,
    correctOption,
    correctReplies,
    wrongReplies,
    aiResult,
    pickIndex,
  } = params;

  const pickFromPool = (pool: string[]): string => {
    const clean = pool.map((s) => String(s || "").trim()).filter(Boolean);
    if (clean.length === 0) return "";
    if (typeof pickIndex === "number" && Number.isFinite(pickIndex)) {
      return clean[Math.abs(Math.floor(pickIndex)) % clean.length];
    }
    return clean[Math.floor(Math.random() * clean.length)];
  };

  let verdict: "CORRECT" | "WRONG" | "IGNORE" = deterministicVerdict;
  let replyText = "";
  let source: "AI" | "SHEET" = "SHEET";
  let rejectedAiReason: string | null = null;

  if (aiResult && aiResult.verdict) {
    // Table's deterministic verdict always wins over AI when detected
    verdict = deterministicVerdict !== "IGNORE" ? deterministicVerdict : aiResult.verdict;
    const candidateReply = String(aiResult.reply || "").trim();

    if (deterministicVerdict !== "IGNORE" && aiResult.verdict !== deterministicVerdict) {
      replyText = pickFromPool(verdict === "CORRECT" ? correctReplies : wrongReplies);
      source = "SHEET";
      rejectedAiReason = `AI verdict "${aiResult.verdict}" disagreed with table verdict "${deterministicVerdict}"`;
    } else if ((verdict === "CORRECT" || verdict === "WRONG") && !candidateReply) {
      replyText = pickFromPool(verdict === "CORRECT" ? correctReplies : wrongReplies);
      source = "SHEET";
      rejectedAiReason = "AI returned empty reply text";
    } else if (
      (verdict === "CORRECT" || verdict === "WRONG") &&
      doesReplyContradictOption(candidateReply, correctOption)
    ) {
      replyText = pickFromPool(verdict === "CORRECT" ? correctReplies : wrongReplies);
      source = "SHEET";
      rejectedAiReason = `AI reply contradicted table's official answer (${correctOption})`;
    } else {
      replyText = candidateReply;
      source = "AI";
    }
  } else if (verdict === "CORRECT" || verdict === "WRONG") {
    replyText = pickFromPool(verdict === "CORRECT" ? correctReplies : wrongReplies);
    source = "SHEET";
  }

  return { verdict, replyText, source, rejectedAiReason };
}

/**
 * Cleans a raw spreadsheet Facebook ID without rounding 17-19 digit integers.
 * Handles leading spreadsheet apostrophes, spaces, and exact numeric suffixes.
 */
export function normalizeFacebookIdString(val: unknown): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "number" && Number.isFinite(val)) {
    return Math.trunc(val).toString();
  }
  const s = String(val)
    .trim()
    .replace(/^'+/, "")
    .replace(/[\s\u00A0\u202F]+/g, "");
  if (!s) return "";
  // Expand scientific notation strings like "1.22129E+17" to integer digits for matching
  const sci = s.match(/^(\d+)(?:\.(\d+))?[eE]\+(\d+)$/);
  if (sci) {
    const intPart = sci[1];
    const fracPart = sci[2] || "";
    const exp = Number(sci[3]);
    if (Number.isFinite(exp) && exp >= 0 && exp <= 30) {
      const digits = intPart + fracPart;
      if (fracPart.length <= exp) {
        return digits + "0".repeat(exp - fracPart.length);
      }
      return digits.slice(0, intPart.length + exp);
    }
  }
  return s;
}

/**
 * Attempts to repair a broken/truncated/missing-prefix comment Media ID by finding
 * a UNIQUE matching live Reel ID in the catalog. Returns null if ambiguous or unmatched.
 */
export function findBestMatchingReelId(
  rawMediaId: string,
  liveReelIds: string[],
  pageIdPrefix?: string,
): { matchedId: string; reason: string } | null {
  const cleaned = normalizeFacebookIdString(rawMediaId);
  if (!cleaned) return null;

  const liveSet = new Set(liveReelIds.map((id) => id.trim()).filter((id) => !isAutoSyncPlaceholder(id)));
  if (liveSet.has(cleaned)) {
    return { matchedId: cleaned, reason: "exact match" };
  }

  const liveList = Array.from(liveSet);
  const rawSuffix = getMediaSuffix(cleaned).replace(/\D/g, "");
  const pageId = String(pageIdPrefix || "").trim();

  // 1. Direct PageID + suffix match (when Page ID prefix was missing)
  if (pageId && rawSuffix.length >= 8) {
    const withPage = `${pageId}_${rawSuffix}`;
    if (liveSet.has(withPage)) {
      return { matchedId: withPage, reason: "added missing Page ID prefix" };
    }
  }

  // 2. Exact suffix match against any live Reel (missing or wrong Page ID prefix)
  if (rawSuffix.length >= 8) {
    const suffixMatches = liveList.filter((id) => getMediaSuffix(id) === rawSuffix);
    if (suffixMatches.length === 1) {
      return { matchedId: suffixMatches[0], reason: "matched unique Reel suffix" };
    }
  }

  // 3. Excel IEEE-754 float rounding match (trailing zeros replacing last 1-6 digits)
  const strippedTrailingZeros = rawSuffix.replace(/0+$/, "");
  if (
    rawSuffix.length >= 12 &&
    rawSuffix.length - strippedTrailingZeros.length >= 1 &&
    strippedTrailingZeros.length >= 8
  ) {
    const roundedMatches = liveList.filter((id) => {
      const liveSuffix = getMediaSuffix(id);
      return (
        Math.abs(liveSuffix.length - rawSuffix.length) <= 1 &&
        liveSuffix.startsWith(strippedTrailingZeros)
      );
    });
    if (roundedMatches.length === 1) {
      return {
        matchedId: roundedMatches[0],
        reason: `repaired Excel-rounded ID (matched prefix ${strippedTrailingZeros}…)`,
      };
    }
  }

  // 4. Truncated trailing digits match (ONLY when length >= 9 and uniquely matches one Reel)
  if (rawSuffix.length >= 9) {
    const prefixMatches = liveList.filter((id) => {
      const liveSuffix = getMediaSuffix(id);
      return liveSuffix.startsWith(rawSuffix) || rawSuffix.startsWith(liveSuffix);
    });
    if (prefixMatches.length === 1) {
      return {
        matchedId: prefixMatches[0],
        reason: "repaired truncated/extended Reel ID prefix",
      };
    }
  }

  return null;
}

export interface RecentProbeComment {
  suffix: string;
  seen: boolean;
}

export interface DeltaCheckInput {
  prevFp: string | undefined;
  topCount: number;
  topLatestSuffix: string;
  topLatestSeen: boolean;
  topRecentIds?: RecentProbeComment[];
  streamCount?: number;
  streamLatestSuffix?: string;
  streamLatestSeen?: boolean;
  streamRecentIds?: RecentProbeComment[];
  loggedCountForMedia: number;
}

/**
 * Decides whether a Reel requires a full dual-filter comment scrape.
 * Compares both `toplevel` and `stream` counts/latest IDs, inspects up to the 5
 * newest comments from each feed (catching out-of-order/missed comments behind
 * a newer processed comment), and compares Facebook's reported total against
 * how many comments we already logged.
 */
export function shouldProbeTriggerFullFetch(input: DeltaCheckInput): {
  needsFullFetch: boolean;
  newFp: string;
  reason: string;
} {
  const {
    prevFp,
    topCount,
    topLatestSuffix,
    topLatestSeen,
    topRecentIds,
    streamCount,
    streamLatestSuffix,
    streamLatestSeen,
    streamRecentIds,
    loggedCountForMedia,
  } = input;

  const hasStream = typeof streamCount === "number";
  const newFp = hasStream
    ? `${topCount}:${topLatestSuffix}:${streamCount}:${streamLatestSuffix || ""}`
    : `${topCount}:${topLatestSuffix}`;

  const topWindowLen = Array.isArray(topRecentIds) ? topRecentIds.length : 0;
  const unseenTopRecent = Array.isArray(topRecentIds)
    ? topRecentIds.some((item) => Boolean(item.suffix) && !item.seen)
    : false;
  const unseenStreamRecent = Array.isArray(streamRecentIds)
    ? streamRecentIds.some((item) => Boolean(item.suffix) && !item.seen)
    : false;

  if (prevFp === undefined) {
    if ((topLatestSuffix && !topLatestSeen) || unseenTopRecent) {
      return { needsFullFetch: true, newFp, reason: "first scan with unseen recent top-level comment" };
    }
    const streamHasUnseen =
      streamRecentIds !== undefined
        ? unseenStreamRecent
        : Boolean(streamLatestSuffix && !streamLatestSeen);
    if (hasStream && streamHasUnseen) {
      return { needsFullFetch: true, newFp, reason: "first scan with unseen recent stream comment" };
    }
    // Only scrape on count-only mismatch when the probe didn't already inspect recent IDs
    // (or nothing is logged yet while probe returned no recent IDs).
    if (topCount > loggedCountForMedia && topWindowLen === 0) {
      return { needsFullFetch: true, newFp, reason: `first scan (${topCount} on FB > ${loggedCountForMedia} logged)` };
    }
    return { needsFullFetch: false, newFp, reason: "baseline initialized (recent comments already in database)" };
  }

  // Always check whether ANY of the recent top-level or stream comments are unseen,
  // even when the count/latest fingerprint matches (catches missed comments at positions #2-#10).
  if (unseenTopRecent) {
    return { needsFullFetch: true, newFp, reason: "unseen comment detected among newest top-level comments" };
  }
  if (hasStream && unseenStreamRecent) {
    return { needsFullFetch: true, newFp, reason: "unseen comment detected among newest stream comments" };
  }

  if (prevFp === newFp) {
    return { needsFullFetch: false, newFp, reason: "unchanged fingerprint" };
  }

  const parts = String(prevFp).split(":");
  const prevTopCount = Number(parts[0] || "0");
  const prevTopLatestSuffix = parts[1] || "";
  const prevHasStream = parts.length >= 4;
  const prevStreamCount = prevHasStream ? Number(parts[2] || "0") : undefined;
  const prevStreamLatestSuffix = prevHasStream ? parts[3] || "" : undefined;

  const topDelta = topCount - prevTopCount;
  if (topDelta > 0 && (topWindowLen === 0 || topDelta > topWindowLen)) {
    return { needsFullFetch: true, newFp, reason: `top-level count burst (${prevTopCount} -> ${topCount})` };
  }
  if (topLatestSuffix && topLatestSuffix !== prevTopLatestSuffix && !topLatestSeen) {
    return { needsFullFetch: true, newFp, reason: "new unseen top-level comment" };
  }

  if (hasStream) {
    // Do not trigger full scrape just because stream count increased (e.g. our own bot replies
    // or IGNORED comments) when all recent top-level probe comments are already seen.
    if (
      prevHasStream &&
      prevStreamCount !== undefined &&
      streamCount! > prevStreamCount &&
      streamRecentIds === undefined
    ) {
      return { needsFullFetch: true, newFp, reason: `stream count increased (${prevStreamCount} -> ${streamCount})` };
    }
    if (
      prevHasStream &&
      streamLatestSuffix &&
      streamLatestSuffix !== prevStreamLatestSuffix &&
      !streamLatestSeen &&
      streamRecentIds === undefined
    ) {
      return { needsFullFetch: true, newFp, reason: "new unseen stream comment" };
    }
    if (!prevHasStream && streamLatestSuffix && !streamLatestSeen && streamLatestSuffix !== topLatestSuffix && streamRecentIds === undefined) {
      return { needsFullFetch: true, newFp, reason: "stream revealed unseen comment missed by toplevel" };
    }
  }

  return { needsFullFetch: false, newFp, reason: "already processed, ignored, or comment deleted" };
}

export interface PaginationDecisionInput {
  filterMode: "toplevel" | "stream";
  hasNext: boolean;
  pageRound: number;
  unseenTopLevelOnPage: number;
  unseenAnyOnPage: number;
  forceDeepScan?: boolean;
  reportedSummaryTotal?: number;
  loggedCountForMedia?: number;
  fetchedCountSoFar?: number;
  maxPages?: number;
}

/**
 * Determines whether comment pagination should advance to the next Graph API page.
 * Stops immediately once a reverse-chronological page has 0 unseen comments (so
 * old and IGNORED comments already in the database are never re-scanned), unless
 * `forceDeepScan` is explicitly requested.
 */
export function shouldContinueCommentPagination(input: PaginationDecisionInput): boolean {
  const {
    filterMode,
    hasNext,
    pageRound,
    unseenTopLevelOnPage,
    unseenAnyOnPage,
    forceDeepScan = false,
    maxPages = 12,
  } = input;

  if (!hasNext || pageRound >= maxPages) return false;
  if (unseenTopLevelOnPage > 0) return true;
  if (forceDeepScan) return true;

  if (filterMode === "toplevel") {
    return false;
  }

  // In filter=stream, keep paginating up to 5 pages only while unseen non-admin top-level comments remain
  return unseenAnyOnPage > 0 && pageRound < 5;
}

export function isReelReadyToAnswer(reel: {
  mediaId: string;
  correctOption?: string | null;
  correctReplies?: string[] | null;
  wrongReplies?: string[] | null;
}): boolean {
  if (isAutoSyncPlaceholder(reel.mediaId)) return false;
  const opt = String(reel.correctOption || "").trim().toUpperCase();
  if (!["A", "B", "C", "D"].includes(opt)) return false;
  const hasCorrect =
    Array.isArray(reel.correctReplies) && reel.correctReplies.some((s) => Boolean(String(s || "").trim()));
  const hasWrong =
    Array.isArray(reel.wrongReplies) && reel.wrongReplies.some((s) => Boolean(String(s || "").trim()));
  return hasCorrect && hasWrong;
}

export function isGenericFallbackTemplates(correctOption: string, correctReplies: string[]): boolean {
  const defaultCorrect = buildCorrectTemplates(correctOption);
  if (!Array.isArray(correctReplies) || correctReplies.length !== defaultCorrect.length) return false;
  return correctReplies[0] === defaultCorrect[0] && correctReplies[1] === defaultCorrect[1];
}

/**
 * Returns true if a paused live Reel already has complete quiz data in the database
 * and was NOT explicitly paused by the user (or left with an unlinked guessed answer).
 */
export function shouldAutoReactivateReel(reel: {
  mediaId: string;
  active: boolean;
  manuallyPaused?: boolean;
  pauseReason?: string;
  source?: string;
  correctOption?: string;
  correctReplies?: string[];
  wrongReplies?: string[];
}): boolean {
  if (reel.active) return false;
  if (reel.manuallyPaused) return false;
  if (!isReelReadyToAnswer(reel)) return false;

  const reason = String(reel.pauseReason || "").toLowerCase();
  if (
    reason.includes("manual") ||
    reason.includes("marked no") ||
    reason.includes("missing official answer") ||
    reason.includes("no auto_sync match") ||
    reason.includes("sample demo") ||
    reason.includes("demo seed")
  ) {
    return false;
  }

  // Never auto-activate an unlinked FACEBOOK_SYNC post that only has generic guessed templates
  if (
    reel.source === "FACEBOOK_SYNC" &&
    isGenericFallbackTemplates(reel.correctOption || "B", reel.correctReplies || [])
  ) {
    return false;
  }

  return true;
}

export type MultiProbeErrorKind = "ALIAS_SYNTAX_ERROR" | "OBJECT_MISSING" | "TRANSIENT" | "OTHER";

/**
 * Classifies Meta Graph API multi-ID probe errors so missing/deleted object errors
 * bypass redundant `topOnly` retries and go straight to isolated per-Reel fallback.
 */
export function classifyMultiProbeError(httpStatus: number, bodyText: string): MultiProbeErrorKind {
  if (httpStatus === 429 || httpStatus >= 500) return "TRANSIENT";
  let code: number | undefined;
  let msg = bodyText || "";
  try {
    const parsed = JSON.parse(bodyText) as { error?: { code?: number; message?: string } };
    if (parsed?.error) {
      const parsedCode = Number(parsed.error.code);
      if (Number.isFinite(parsedCode)) code = parsedCode;
      if (parsed.error.message) msg = parsed.error.message;
    }
  } catch {
    // keep raw bodyText
  }

  if (code !== undefined && [1, 2, 4, 17, 32, 341, 613].includes(code)) {
    return "TRANSIENT";
  }
  if (code === 100 && /nonexisting field|stream_comments|\.as\(/i.test(msg)) {
    return "ALIAS_SYNTAX_ERROR";
  }
  if (
    code === 10 ||
    /\(#10\)|does not exist|cannot be loaded due to missing permission|unsupported get request/i.test(msg)
  ) {
    return "OBJECT_MISSING";
  }
  if (code === 100) {
    return "OBJECT_MISSING";
  }
  return "OTHER";
}

export interface StreamProbeEntryInput {
  id: string;
  isSub: boolean;
  fromId?: string;
}

/**
 * Filters `filter=stream` probe items down to top-level, non-Page comments before
 * checking `processedIds`, preventing sub-comment replies (which are never stored
 * in top-level `processedComments`) from triggering false full-scrape loops.
 */
export function buildStreamRecentTopLevelChecks(
  entries: StreamProbeEntryInput[] | undefined,
  pageId: string,
  processedIds: Set<string>,
): RecentProbeComment[] | undefined {
  if (!Array.isArray(entries)) return undefined;
  const cleanPageId = String(pageId || "").trim();
  return entries
    .filter((entry) => Boolean(entry?.id) && !entry.isSub && (!cleanPageId || entry.fromId !== cleanPageId))
    .map((entry) => ({
      suffix: getMediaSuffix(entry.id),
      seen: processedIds.has(entry.id),
    }));
}

export function buildScrapeSummaryMessage(params: {
  newlyQueued: number;
  autoLoggedReplied: number;
  autoLoggedAdmin: number;
  failedCount: number;
}): string {
  const { newlyQueued, autoLoggedReplied, autoLoggedAdmin, failedCount } = params;
  const baselineParts: string[] = [];
  if (autoLoggedReplied > 0) baselineParts.push(`${autoLoggedReplied} already-replied`);
  if (autoLoggedAdmin > 0) baselineParts.push(`${autoLoggedAdmin} admin`);
  const baselineSuffix = baselineParts.length > 0 ? ` (baseline-logged ${baselineParts.join(", ")})` : "";
  const failedSuffix = failedCount > 0 ? ` (${failedCount} Reel(s) failed and will retry next cycle)` : "";
  return `Queued ${newlyQueued} new unanswered top-level comment(s)${baselineSuffix}.${failedSuffix}`;
}

export function getIgDeltaStateKey(igMediaId: string): string {
  return `ig:${String(igMediaId || "").trim()}`;
}

export function isIgOwnerIdentity(params: {
  fromId?: string | null;
  username?: string | null;
  igUserId?: string | null;
  igUsername?: string | null;
}): boolean {
  const cleanFromId = String(params.fromId || "").trim();
  const cleanIgUserId = String(params.igUserId || "").trim();
  if (cleanFromId && cleanIgUserId && cleanFromId === cleanIgUserId) {
    return true;
  }
  const cleanUser = String(params.username || "").trim().toLowerCase();
  const cleanOwner = String(params.igUsername || "").trim().toLowerCase();
  return Boolean(cleanUser && cleanOwner && cleanUser === cleanOwner);
}

export function hasIgOwnerReplied(
  replies: Array<{ id?: string; username?: string; from?: { id?: string; username?: string } }> | undefined,
  igUserId: string,
  igUsername: string,
): boolean {
  if (!Array.isArray(replies) || replies.length === 0) return false;
  return replies.some((r) =>
    isIgOwnerIdentity({
      fromId: r?.from?.id,
      username: r?.username || r?.from?.username,
      igUserId,
      igUsername,
    }),
  );
}

export interface PaginationResult<T> {
  items: T[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
}

export function paginateItems<T>(
  allItems: T[],
  requestedPage: number,
  requestedPageSize = 25,
  maxPageSize = 200,
): PaginationResult<T> {
  const safeSize = Math.max(
    1,
    Math.min(maxPageSize, Math.round(Number(requestedPageSize) || 25)),
  );
  const totalItems = Array.isArray(allItems) ? allItems.length : 0;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const rawPage = Math.round(Number(requestedPage) || 1);
  const page = Math.max(1, Math.min(totalPages, rawPage));
  const offset = (page - 1) * safeSize;
  const items = totalItems > 0 ? allItems.slice(offset, offset + safeSize) : [];
  const startIndex = items.length > 0 ? offset + 1 : 0;
  const endIndex = items.length > 0 ? offset + items.length : 0;

  return {
    items,
    page,
    pageSize: safeSize,
    totalItems,
    totalPages,
    startIndex,
    endIndex,
  };
}

export interface InstagramLinkFields {
  igMediaId?: string;
  igPermalink?: string;
  igMatchedScore?: number;
  igViews?: number | null;
  igUpdatedAt?: string;
}

/**
 * Copies Instagram link metadata from `source` to `target` without ever
 * deleting or overwriting an existing `target.igMediaId`.
 */
export function mergeInstagramLinkFields<T extends InstagramLinkFields>(
  target: T,
  source: Partial<InstagramLinkFields> | null | undefined,
): T {
  if (!source) return target;
  const targetIgId = String(target.igMediaId || "").trim();
  const sourceIgId = String(source.igMediaId || "").trim();

  if (!targetIgId && sourceIgId) {
    target.igMediaId = sourceIgId;
    if (source.igPermalink) target.igPermalink = source.igPermalink;
    if (source.igMatchedScore !== undefined) target.igMatchedScore = source.igMatchedScore;
    if (source.igUpdatedAt) target.igUpdatedAt = source.igUpdatedAt;
  } else if (targetIgId && (!sourceIgId || targetIgId === sourceIgId)) {
    if (!target.igPermalink && source.igPermalink) target.igPermalink = source.igPermalink;
    if (target.igMatchedScore === undefined && source.igMatchedScore !== undefined) {
      target.igMatchedScore = source.igMatchedScore;
    }
    if (!target.igUpdatedAt && source.igUpdatedAt) target.igUpdatedAt = source.igUpdatedAt;
  }

  if (target.igViews === undefined && source.igViews !== undefined) {
    target.igViews = source.igViews;
  }
  return target;
}

/**
 * Returns unlinked catalog Reels ordered so live Facebook Reels come first
 * (newest-first) followed by AUTO_SYNC placeholders. When `includeOldArchive`
 * is false, limits live candidates to the newest `recentLiveLimit` unlinked
 * Reels so routine IG syncs never scan hundreds of old archived Reels.
 */
export function selectInstagramSyncCandidates<
  T extends { mediaId: string; igMediaId?: string; updatedAt?: string; source?: string },
>(
  reels: T[],
  options?: { includeOldArchive?: boolean; recentLiveLimit?: number },
): {
  liveUnlinked: T[];
  placeholderUnlinked: T[];
} {
  const includeOldArchive = Boolean(options?.includeOldArchive);
  const recentLiveLimit = Math.max(1, options?.recentLiveLimit ?? 40);

  const liveAll: T[] = [];
  const placeholders: T[] = [];

  for (const r of reels) {
    const mid = String(r.mediaId || "").trim();
    if (!mid || isDemoSeedMediaId(mid)) continue;
    if (String(r.igMediaId || "").trim()) continue;
    if (isAutoSyncPlaceholder(mid)) {
      placeholders.push(r);
    } else {
      liveAll.push(r);
    }
  }

  const sortedLive = sortReelsNewestFirst(liveAll);
  const liveUnlinked = includeOldArchive ? sortedLive : sortedLive.slice(0, recentLiveLimit);
  const placeholderUnlinked = sortReelsNewestFirst(placeholders);

  return { liveUnlinked, placeholderUnlinked };
}

export interface InstagramSyncStrategy {
  isFullSync: boolean;
  maxPages: number;
  pageSize: number;
  stopWhenKnown: boolean;
  includeOldArchiveCandidates: boolean;
}

/**
 * First IG run (or explicit Full Rescan / 0 IG links) scrapes ALL IG media pages
 * to link the full catalog once; subsequent scheduled/manual runs only fetch
 * newly live IG posts until reaching an already-linked IG Reel ID.
 */
export function getInstagramSyncStrategy(params: {
  igInitialSyncCompleted?: boolean;
  knownIgLinkedCount: number;
  forceDeepScan?: boolean;
}): InstagramSyncStrategy {
  const isFullSync =
    Boolean(params.forceDeepScan) ||
    !params.igInitialSyncCompleted ||
    params.knownIgLinkedCount === 0;

  if (isFullSync) {
    return {
      isFullSync: true,
      maxPages: 50,
      pageSize: 50,
      stopWhenKnown: false,
      includeOldArchiveCandidates: true,
    };
  }

  return {
    isFullSync: false,
    maxPages: 3,
    pageSize: 25,
    stopWhenKnown: true,
    includeOldArchiveCandidates: true,
  };
}

export function filterReelsCatalog<
  T extends {
    mediaId: string;
    igMediaId?: string;
    title: string;
    correctKeywords: string[];
    active: boolean;
    updatedAt: string;
  },
>(reels: T[], status = "all", search = ""): T[] {
  const normalizedStatus = String(status || "all").trim().toLowerCase();
  const normalizedSearch = String(search || "").trim().toLowerCase();

  let filtered = reels;
  if (normalizedStatus === "live") {
    filtered = filtered.filter((r) => !isAutoSyncPlaceholder(r.mediaId));
  } else if (normalizedStatus === "placeholder") {
    filtered = filtered.filter((r) => isAutoSyncPlaceholder(r.mediaId));
  } else if (normalizedStatus === "active") {
    filtered = filtered.filter((r) => r.active && !isAutoSyncPlaceholder(r.mediaId));
  } else if (normalizedStatus === "inactive") {
    filtered = filtered.filter((r) => !r.active);
  } else if (normalizedStatus === "instagram") {
    filtered = filtered.filter((r) => Boolean(r.igMediaId?.trim()));
  } else if (normalizedStatus === "ig_unlinked") {
    filtered = filtered.filter((r) => !r.igMediaId?.trim());
  }

  if (normalizedSearch) {
    filtered = filtered.filter(
      (r) =>
        r.mediaId.toLowerCase().includes(normalizedSearch) ||
        (r.igMediaId || "").toLowerCase().includes(normalizedSearch) ||
        r.title.toLowerCase().includes(normalizedSearch) ||
        r.correctKeywords.some((k) => k.toLowerCase().includes(normalizedSearch)),
    );
  }

  return sortReelsNewestFirst(filtered);
}


