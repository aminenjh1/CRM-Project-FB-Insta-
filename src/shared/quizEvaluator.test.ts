import test from "node:test";
import assert from "node:assert/strict";
import {
  isAutoSyncPlaceholder,
  isDemoSeedMediaId,
  getMediaSuffix,
  normalizeText,
  evaluateUserComment,
  evaluateUserCommentDetailed,
  extractOptionLetters,
  extractKeywordsFromCaption,
  levenshteinDistance,
  sortReelIdsNewestFirst,
  extractInsightMetricValue,
  computeNextRunTimestamp,
  computeNextOffsetRunTimestamp,
  getUpcomingClockSlots,
  selectReelsToProbe,
  sanitizeSpreadsheetCell,
  sortCommentsNewestFirst,
  sortReelsNewestFirst,
  buildFacebookPostCaption,
  matchScheduledReelToCaption,
  matchCatalogReelToCaption,
  extractExplicitCorrectLetter,
  extractCaptionDeclaredAnswer,
  doesReplyContradictOption,
  resolveVerifiedReply,
  normalizeFacebookIdString,
  findBestMatchingReelId,
  shouldProbeTriggerFullFetch,
  shouldContinueCommentPagination,
  isReelReadyToAnswer,
  isGenericFallbackTemplates,
  shouldAutoReactivateReel,
  buildCorrectTemplates,
  buildWrongTemplates,
  classifyMultiProbeError,
  buildStreamRecentTopLevelChecks,
  buildScrapeSummaryMessage,
  getIgDeltaStateKey,
  isIgOwnerIdentity,
  hasIgOwnerReplied,
  paginateItems,
  normalizeCommentTimestamp,
  isSeedTestCommentNotInCatalog,
  mergeInstagramLinkFields,
  selectInstagramSyncCandidates,
  getInstagramSyncStrategy,
  filterReelsCatalog,
} from "./quizEvaluator";

test("isAutoSyncPlaceholder detects live vs placeholder IDs", () => {
  assert.equal(isAutoSyncPlaceholder("1402910556233593_122198345001"), false);
  assert.equal(isAutoSyncPlaceholder("AUTO_SYNC_REEL_ID_001"), true);
  assert.equal(isAutoSyncPlaceholder("auto_sync_reel_99"), true);
  assert.equal(isAutoSyncPlaceholder(""), true);
  assert.equal(isAutoSyncPlaceholder("not_numeric"), true);
  assert.equal(isDemoSeedMediaId("1402910556233593_122198841021"), true);
  assert.equal(isDemoSeedMediaId("1402910556233593_122127958671492977"), false);
});

test("getMediaSuffix extracts post id after underscore", () => {
  assert.equal(getMediaSuffix("1402910556233593_987654321"), "987654321");
  assert.equal(getMediaSuffix("987654321"), "987654321");
});

test("normalizeText strips accents and normalizes apostrophes", () => {
  assert.equal(normalizeText("C’est la Réponse  Éiffel !"), "c'est la reponse eiffel !");
});

test("levenshteinDistance computes accurate edit distance", () => {
  assert.equal(levenshteinDistance("paris", "paris"), 0);
  assert.equal(levenshteinDistance("eiffel", "eifel"), 1);
  assert.equal(levenshteinDistance("napoleon", "napolen"), 1);
});

test("extractOptionLetters handles French phrasing without false positives", () => {
  assert.deepEqual(Array.from(extractOptionLetters(normalizeText("C'est la B"))), ["B"]);
  assert.deepEqual(Array.from(extractOptionLetters(normalizeText("je pense option 3"))), ["C"]);
  assert.deepEqual(Array.from(extractOptionLetters(normalizeText("A"))), ["A"]);
  assert.deepEqual(Array.from(extractOptionLetters(normalizeText("d'accord merci"))), []);
  assert.deepEqual(Array.from(extractOptionLetters(normalizeText("c'est super"))), []);
});

test("evaluateUserComment evaluates exact, fuzzy, and letter answers", () => {
  const correctKws = ["tour eiffel", "eiffel", "gustave eiffel", "b"];
  const wrongKws = ["louvre", "notre dame", "arc de triomphe", "a", "c", "d"];

  assert.equal(evaluateUserComment("B", "B", correctKws, wrongKws), "CORRECT");
  assert.equal(evaluateUserComment("Je dis la tour eifel", "B", correctKws, wrongKws), "CORRECT");
  assert.equal(evaluateUserComment("C'est le Louvre !", "B", correctKws, wrongKws), "WRONG");
  assert.equal(evaluateUserComment("option D", "B", correctKws, wrongKws), "WRONG");
  assert.equal(evaluateUserComment("super vidéo bravo", "B", correctKws, wrongKws), "IGNORE");

  const detailed = evaluateUserCommentDetailed("réponse B", "B", correctKws, wrongKws);
  assert.equal(detailed.verdict, "CORRECT");
  assert.deepEqual(detailed.detectedLetters, ["B"]);
});

test("extractKeywordsFromCaption filters stop tags and splits camelCase", () => {
  const kws = extractKeywordsFromCaption("Quiz du jour #QuizLabDefi #MontBlanc #TourEiffel #Histoire");
  assert.deepEqual(kws, ["mont blanc", "tour eiffel"]);
});

test("sortReelIdsNewestFirst uses BigInt ordering for large Meta IDs", () => {
  const sorted = sortReelIdsNewestFirst([
    "1402910556233593_122198345001",
    "1402910556233593_122198345999",
    "1402910556233593_122198345050",
  ]);
  assert.deepEqual(sorted, [
    "1402910556233593_122198345999",
    "1402910556233593_122198345050",
    "1402910556233593_122198345001",
  ]);
});

test("extractInsightMetricValue respects priority and preserves measured zeros", () => {
  const val = extractInsightMetricValue(
    {
      data: [
        { name: "total_video_views", values: [{ value: 120 }] },
        { name: "fb_reels_total_plays", values: [{ value: 0 }] },
      ],
    },
    ["fb_reels_total_plays", "total_video_views"],
  );
  assert.equal(val, 0);

  const summed = extractInsightMetricValue(
    {
      data: [{ name: "post_media_view", values: [{ value: { a: 40, b: 60 } }] }],
    },
    ["post_media_view"],
  );
  assert.equal(summed, 100);
});

test("computeNextRunTimestamp aligns runs to strict clock marks all day", () => {
  const t0900 = Date.UTC(2026, 0, 1, 9, 0, 0);
  const t0902 = Date.UTC(2026, 0, 1, 9, 2, 14);
  const t0930 = Date.UTC(2026, 0, 1, 9, 30, 0);
  const t2345 = Date.UTC(2026, 0, 1, 23, 45, 0);

  assert.equal(computeNextRunTimestamp(t0900, 30), t0930);
  assert.equal(computeNextRunTimestamp(t0902, 30), t0930);
  assert.equal(computeNextRunTimestamp(t0930, 30), Date.UTC(2026, 0, 1, 10, 0, 0));
  assert.equal(computeNextRunTimestamp(t2345, 30), Date.UTC(2026, 0, 2, 0, 0, 0));

  // 15-minute and 60-minute clock alignment
  assert.equal(computeNextRunTimestamp(Date.UTC(2026, 0, 1, 9, 12, 0), 15), Date.UTC(2026, 0, 1, 9, 15, 0));
  assert.equal(computeNextRunTimestamp(Date.UTC(2026, 0, 1, 9, 12, 0), 60), Date.UTC(2026, 0, 1, 10, 0, 0));

  // Clamps out-of-range intervals (1..1440)
  assert.equal(computeNextRunTimestamp(t0900, 0), Date.UTC(2026, 0, 1, 9, 1, 0));
  assert.equal(computeNextRunTimestamp(t0900, 9999), Date.UTC(2026, 0, 2, 0, 0, 0));
});

test("getUpcomingClockSlots returns consecutive clock-aligned marks", () => {
  const t0855 = Date.UTC(2026, 0, 1, 8, 55, 0);
  assert.deepEqual(getUpcomingClockSlots(t0855, 30, 3), [
    Date.UTC(2026, 0, 1, 9, 0, 0),
    Date.UTC(2026, 0, 1, 9, 30, 0),
    Date.UTC(2026, 0, 1, 10, 0, 0),
  ]);
});

test("selectReelsToProbe probes all when max=0 or catalog fits, rotates archive otherwise", () => {
  const ids = Array.from({ length: 700 }, (_, i) => `1_${1000 - i}`);
  const unlimited = selectReelsToProbe(ids, 0, 300, 0);
  assert.equal(unlimited.reelsToProbe.length, 700);
  assert.equal(unlimited.nextCursor, 0);

  const firstPass = selectReelsToProbe(ids, 500, 300, 0);
  assert.equal(firstPass.reelsToProbe.length, 500);
  assert.equal(firstPass.nextCursor, 200);

  const secondPass = selectReelsToProbe(ids, 500, 300, firstPass.nextCursor);
  assert.equal(secondPass.reelsToProbe.length, 500);
  assert.equal(secondPass.nextCursor, 0);
});

test("sanitizeSpreadsheetCell prefixes formula characters", () => {
  assert.equal(sanitizeSpreadsheetCell("=SUM(A1:A2)"), "'=SUM(A1:A2)");
  assert.equal(sanitizeSpreadsheetCell("+123"), "'+123");
  assert.equal(sanitizeSpreadsheetCell("Normal title"), "Normal title");
  assert.equal(sanitizeSpreadsheetCell(42), 42);
});

test("sortReelsNewestFirst orders placeholders first and live Reels newest to oldest", () => {
  const sorted = sortReelsNewestFirst([
    { mediaId: "1402910556233593_100", updatedAt: "2026-12-20T00:00:00Z" },
    { mediaId: "AUTO_SYNC_REEL_ID_259", updatedAt: "2026-12-21T00:00:00Z" },
    { mediaId: "1402910556233593_999999999999999999", updatedAt: "2026-12-19T00:00:00Z" },
    { mediaId: "AUTO_SYNC_REEL_ID_362", updatedAt: "2026-12-22T00:00:00Z" },
    { mediaId: "1402910556233593_500", updatedAt: "2026-12-23T00:00:00Z" },
  ]);
  assert.deepEqual(
    sorted.map((r) => r.mediaId),
    [
      "AUTO_SYNC_REEL_ID_362",
      "AUTO_SYNC_REEL_ID_259",
      "1402910556233593_999999999999999999",
      "1402910556233593_500",
      "1402910556233593_100",
    ],
  );
});

test("sortCommentsNewestFirst orders comments by timestamp descending then post ID and comment ID", () => {
  const sorted = sortCommentsNewestFirst([
    { commentId: "122129071701492977_999", mediaId: "1402910556233593_122129071701492977", timestamp: "2026-12-24T00:56:06.687Z" },
    { commentId: "c_10", timestamp: "2026-12-20T10:00:00.000Z" },
    { commentId: "122129142111492977_100", mediaId: "1402910556233593_122129142111492977", timestamp: "2026-12-24T00:56:06.687Z" },
    { commentId: "c_12", timestamp: "2026-12-22T09:00:00.000Z" },
    { commentId: "c_15", timestamp: "2026-12-22T09:00:00.000Z" },
    { commentId: "c_01", timestamp: "invalid-date" },
  ]);
  assert.deepEqual(
    sorted.map((c) => c.commentId),
    ["122129142111492977_100", "122129071701492977_999", "c_15", "c_12", "c_10", "c_01"],
  );
});

test("normalizeCommentTimestamp parses Meta timestamps and falls back safely", () => {
  assert.equal(
    normalizeCommentTimestamp("2026-12-24T12:30:00+0000", "2026-12-24T00:00:00.000Z"),
    "2026-12-24T12:30:00.000Z",
  );
  assert.equal(
    normalizeCommentTimestamp("2026-12-24T15:10:05.000Z", "2026-12-24T00:00:00.000Z"),
    "2026-12-24T15:10:05.000Z",
  );
  assert.equal(
    normalizeCommentTimestamp("", "2026-12-24T00:00:00.000Z"),
    "2026-12-24T00:00:00.000Z",
  );
  assert.equal(
    normalizeCommentTimestamp("not-a-date", "2026-12-24T00:00:00.000Z"),
    "2026-12-24T00:00:00.000Z",
  );
});

test("isSeedTestCommentNotInCatalog detects orphan seed comments without touching live catalog comments", () => {
  const reels = [{ mediaId: "1402910556233593_122129071701492977" }];
  assert.equal(
    isSeedTestCommentNotInCatalog(
      { commentId: "c_90101", mediaId: "1402910556233593_122198841021" },
      reels,
    ),
    true,
  );
  assert.equal(
    isSeedTestCommentNotInCatalog(
      { commentId: "122129071701492977_1702714424833569", mediaId: "1402910556233593_122129071701492977" },
      reels,
    ),
    false,
  );
  assert.equal(
    isSeedTestCommentNotInCatalog(
      { commentId: "999999_111111", mediaId: "1402910556233593_999999" },
      reels,
    ),
    false,
  );
  // Kept when demo Reel IS in catalog
  assert.equal(
    isSeedTestCommentNotInCatalog(
      { commentId: "c_90101", mediaId: "1402910556233593_122198841021" },
      [{ mediaId: "1402910556233593_122198841021" }],
    ),
    false,
  );
});

test("buildFacebookPostCaption merges message, attachment description, and story cleanly", () => {
  const combined = buildFacebookPostCaption({
    message: "Les golfes du Nord",
    attachments: {
      data: [{ description: "Un bras de mer glacé s’enfonce au nord de la mer Baltique." }],
    },
    story: "QuizLab Défi a publié un Reel.",
  });
  assert.ok(combined.includes("Les golfes du Nord"));
  assert.ok(combined.includes("mer Baltique"));
});

test("matchScheduledReelToCaption matches scheduled AUTO_SYNC posts by description and avoids false positives", () => {
  const placeholders = [
    {
      mediaId: "AUTO_SYNC_REEL_ID_253",
      title:
        "Les golfes du Nord 🌍 — Un bras de mer glacé s’enfonce au nord de la mer Baltique entre deux voisins scandinaves. Savez-vous quel pays borde sa rive orientale ? | Question : Quel pays est séparé de la Suède par le golfe de Botnie ? | Options : A) Le Danemark | B) La Norvège | C) L’Estonie | D) La Finlande | Réponse : D) La Finlande",
    },
    {
      mediaId: "AUTO_SYNC_REEL_ID_254",
      title:
        "La cour de Versailles ⚜️ — Un château agrandi à la mesure du pouvoir royal devient le centre politique et mondain de la France. Vous souvenez-vous du roi qui s’y installe durablement ? | Question : Quel souverain a fait de Versailles sa résidence principale en 1682 ? | Options : A) Henri IV | B) Louis XIII | C) Louis XIV | D) Louis XV | Réponse : C) Louis XIV",
    },
    {
      mediaId: "AUTO_SYNC_REEL_ID_259",
      title:
        "Périmètre d’un carré 🔎 — 225 m² : vous connaissez la surface du terrain, mais il faut retrouver le contour complet. Attention à ne pas oublier les quatre côtés ! | Question : Quel est le périmètre d’un carré dont l’aire vaut 225 m² ? | Options : A) 45 m | B) 30 m | C) 60 m | D) 75 m | Réponse : C) 60 m",
    },
    {
      mediaId: "1402910556233593_999",
      title: "Already live reel — should never be returned as placeholder",
    },
  ];

  // Exact description with straight apostrophe and hashtags instead of emoji
  const matchExact = matchScheduledReelToCaption(
    "Les golfes du Nord - Un bras de mer glace s'enfonce au nord de la mer Baltique entre deux voisins scandinaves. Savez-vous quel pays borde sa rive orientale ? #QuizLabDefi #Geographie",
    placeholders,
  );
  assert.ok(matchExact);
  assert.equal(matchExact.reel.mediaId, "AUTO_SYNC_REEL_ID_253");
  assert.equal(matchExact.score, 100);

  // Question-only caption with emojis
  const matchQuestion = matchScheduledReelToCaption(
    "Défi du jour ! Quel souverain a fait de Versailles sa résidence principale en 1682 ? Dites-le en commentaire 👇",
    placeholders,
  );
  assert.ok(matchQuestion);
  assert.equal(matchQuestion.reel.mediaId, "AUTO_SYNC_REEL_ID_254");
  assert.equal(matchQuestion.score, 92);

  // High token overlap when wording slightly differs
  const matchOverlap = matchScheduledReelToCaption(
    "225 m² surface terrain retrouver contour complet quatre côtés carré périmètre aire",
    placeholders,
  );
  assert.ok(matchOverlap);
  assert.equal(matchOverlap.reel.mediaId, "AUTO_SYNC_REEL_ID_259");
  assert.ok(matchOverlap.score >= 60);

  // Respects alreadyMatchedIds so two posts never steal the same placeholder
  const skippedMatched = matchScheduledReelToCaption(
    "Quel souverain a fait de Versailles sa résidence principale en 1682 ?",
    placeholders,
    new Set(["AUTO_SYNC_REEL_ID_254"]),
  );
  assert.equal(skippedMatched, null);

  // Unrelated caption must NOT falsely match any placeholder
  const unrelated = matchScheduledReelToCaption(
    "Quel pays est le plus petit du monde ?",
    placeholders,
  );
  assert.equal(unrelated, null);
});

test("extractExplicitCorrectLetter and extractCaptionDeclaredAnswer never guess B", () => {
  assert.equal(extractExplicitCorrectLetter("C"), "C");
  assert.equal(extractExplicitCorrectLetter("Réponse : C"), "C");
  assert.equal(extractExplicitCorrectLetter("C) La Garonne"), "C");
  assert.equal(extractExplicitCorrectLetter("Option 3"), "C");
  assert.equal(extractExplicitCorrectLetter(""), null);

  assert.equal(
    extractCaptionDeclaredAnswer("Question : Quel fleuve ? | Réponse : C) La Garonne"),
    "C",
  );
  assert.equal(
    extractCaptionDeclaredAnswer("Choisis l'option A, B, C ou D en commentaire !"),
    null,
  );
});

test("doesReplyContradictOption catches wrong answer letters and allows correct option C", () => {
  assert.equal(doesReplyContradictOption("La bonne réponse est bien la C !", "C"), false);
  assert.equal(doesReplyContradictOption("Bravo, c'était l'option C.", "C"), false);
  assert.equal(doesReplyContradictOption("La bonne réponse était B.", "C"), true);
  assert.equal(doesReplyContradictOption("Il fallait choisir l'option A !", "C"), true);
  assert.equal(doesReplyContradictOption("L'option D est la bonne réponse.", "C"), true);
  assert.equal(doesReplyContradictOption("C'est bien la B.", "C"), true);
});

test("resolveVerifiedReply strictly falls back to table replies on verdict mismatch or contradiction", () => {
  const correctPool = ["Exact ! C'est bien la C (table)."];
  const wrongPool = ["Pas cette fois, la bonne réponse est C (table)."];

  // AI contradicts official option C -> reject AI and use table reply
  const contradicted = resolveVerifiedReply({
    deterministicVerdict: "CORRECT",
    correctOption: "C",
    correctReplies: correctPool,
    wrongReplies: wrongPool,
    aiResult: { verdict: "CORRECT", reply: "Bravo, la bonne réponse est bien la B !" },
    pickIndex: 0,
  });
  assert.equal(contradicted.verdict, "CORRECT");
  assert.equal(contradicted.source, "SHEET");
  assert.equal(contradicted.replyText, correctPool[0]);
  assert.ok(contradicted.rejectedAiReason?.includes("contradicted"));

  // AI disagrees with deterministic verdict -> reject AI and use table reply
  const disagreed = resolveVerifiedReply({
    deterministicVerdict: "WRONG",
    correctOption: "C",
    correctReplies: correctPool,
    wrongReplies: wrongPool,
    aiResult: { verdict: "CORRECT", reply: "Bien joué !" },
    pickIndex: 0,
  });
  assert.equal(disagreed.verdict, "WRONG");
  assert.equal(disagreed.source, "SHEET");
  assert.equal(disagreed.replyText, wrongPool[0]);

  // Consistent AI reply -> allowed
  const validAi = resolveVerifiedReply({
    deterministicVerdict: "CORRECT",
    correctOption: "C",
    correctReplies: correctPool,
    wrongReplies: wrongPool,
    aiResult: { verdict: "CORRECT", reply: "Bien joué, la réponse C est tout à fait exacte !" },
    pickIndex: 0,
  });
  assert.equal(validAi.verdict, "CORRECT");
  assert.equal(validAi.source, "AI");
  assert.equal(validAi.rejectedAiReason, null);
});

test("normalizeFacebookIdString preserves 18-digit IDs and expands scientific notation", () => {
  assert.equal(
    normalizeFacebookIdString("'1402910556233593_122129098305492977"),
    "1402910556233593_122129098305492977",
  );
  assert.equal(
    normalizeFacebookIdString(" 122129098305492977 "),
    "122129098305492977",
  );
  assert.equal(normalizeFacebookIdString("1.22129E+17"), "122129000000000000");
  assert.equal(normalizeFacebookIdString("1.2212909830549E+17"), "122129098305490000");
  assert.equal(normalizeFacebookIdString(""), "");
});

test("findBestMatchingReelId repairs missing-prefix, Excel-rounded, and truncated IDs without false positives", () => {
  const catalog = [
    "1402910556233593_122129098305492977",
    "1402910556233593_122188441021998811",
    "1402910556233593_122188441021998822",
    "AUTO_SYNC_REEL_ID_259",
  ];

  // Exact match
  assert.equal(
    findBestMatchingReelId("1402910556233593_122129098305492977", catalog, "1402910556233593")
      ?.matchedId,
    "1402910556233593_122129098305492977",
  );

  // Missing Page ID prefix
  assert.equal(
    findBestMatchingReelId("122129098305492977", catalog, "1402910556233593")?.matchedId,
    "1402910556233593_122129098305492977",
  );

  // Wrong Page ID prefix -> unique suffix match
  assert.equal(
    findBestMatchingReelId("999999999_122129098305492977", catalog)?.matchedId,
    "1402910556233593_122129098305492977",
  );

  // Excel IEEE-754 float rounding (trailing zeros)
  assert.equal(
    findBestMatchingReelId("1.2212909830549E+17", catalog)?.matchedId,
    "1402910556233593_122129098305492977",
  );

  // Truncated trailing digits (unique match)
  assert.equal(
    findBestMatchingReelId("12212909830549", catalog)?.matchedId,
    "1402910556233593_122129098305492977",
  );

  // Ambiguous prefix matching two Reels must return null
  assert.equal(findBestMatchingReelId("1221884410219988", catalog), null);

  // Unrelated ID must return null
  assert.equal(findBestMatchingReelId("123456789012345678", catalog), null);
});

test("shouldProbeTriggerFullFetch catches missed older comments and stream-only comments", () => {
  // First scan: latest comment is already seen, but FB reports 5 comments vs 2 logged -> MUST fetch
  const missedOlder = shouldProbeTriggerFullFetch({
    prevFp: undefined,
    topCount: 5,
    topLatestSuffix: "105",
    topLatestSeen: true,
    streamCount: 6,
    streamLatestSuffix: "105",
    streamLatestSeen: true,
    loggedCountForMedia: 2,
  });
  assert.equal(missedOlder.needsFullFetch, true);
  assert.equal(missedOlder.newFp, "5:105:6:105");

  // Same top-level count & seen latest, but stream shows a brand-new unseen comment -> MUST fetch
  const streamOnly = shouldProbeTriggerFullFetch({
    prevFp: "5:105:6:105",
    topCount: 5,
    topLatestSuffix: "105",
    topLatestSeen: true,
    streamCount: 7,
    streamLatestSuffix: "106",
    streamLatestSeen: false,
    loggedCountForMedia: 5,
  });
  assert.equal(streamOnly.needsFullFetch, true);

  // Legacy 2-part fingerprint migrated when stream reveals an unseen comment
  const migrated = shouldProbeTriggerFullFetch({
    prevFp: "5:105",
    topCount: 5,
    topLatestSuffix: "105",
    topLatestSeen: true,
    streamCount: 6,
    streamLatestSuffix: "200",
    streamLatestSeen: false,
    loggedCountForMedia: 5,
  });
  assert.equal(migrated.needsFullFetch, true);

  // Unchanged 4-part fingerprint -> skip
  const unchanged = shouldProbeTriggerFullFetch({
    prevFp: "5:105:6:105",
    topCount: 5,
    topLatestSuffix: "105",
    topLatestSeen: true,
    streamCount: 6,
    streamLatestSuffix: "105",
    streamLatestSeen: true,
    loggedCountForMedia: 5,
  });
  assert.equal(unchanged.needsFullFetch, false);
});

test("shouldAutoReactivateReel reactivates complete live Reels while honoring manual pauses and unlinked fallbacks", () => {
  const fullLive = {
    mediaId: "1402910556233593_122198837885",
    active: false,
    correctOption: "D",
    correctReplies: ["Bravo Barcelone !"],
    wrongReplies: ["C'était Barcelone (D)."],
    source: "IMPORT",
  };
  assert.equal(isReelReadyToAnswer(fullLive), true);
  assert.equal(shouldAutoReactivateReel(fullLive), true);

  // Placeholder AUTO_SYNC must never count as ready to answer
  assert.equal(
    isReelReadyToAnswer({ ...fullLive, mediaId: "AUTO_SYNC_REEL_ID_259" }),
    false,
  );

  // Manually paused Reel must stay paused
  assert.equal(
    shouldAutoReactivateReel({ ...fullLive, manuallyPaused: true, pauseReason: "Paused manually" }),
    false,
  );

  // Explicitly marked NO in Excel must stay paused
  assert.equal(
    shouldAutoReactivateReel({ ...fullLive, pauseReason: "Marked NO in Excel" }),
    false,
  );

  // Missing official answer must stay paused
  assert.equal(
    shouldAutoReactivateReel({ ...fullLive, pauseReason: "Missing official answer (A/B/C/D)" }),
    false,
  );

  // Unlinked FACEBOOK_SYNC post with generic guessed templates must stay paused until matched
  const genericCorrect = buildCorrectTemplates("B");
  assert.equal(isGenericFallbackTemplates("B", genericCorrect), true);
  assert.equal(
    shouldAutoReactivateReel({
      mediaId: "1402910556233593_999999999999",
      active: false,
      correctOption: "B",
      correctReplies: genericCorrect,
      wrongReplies: buildWrongTemplates("B"),
      source: "FACEBOOK_SYNC",
    }),
    false,
  );

  // Linked FACEBOOK_SYNC post with custom table replies should be reactivated
  assert.equal(
    shouldAutoReactivateReel({
      mediaId: "1402910556233593_999999999998",
      active: false,
      correctOption: "C",
      correctReplies: ["Exact, c'est bien la Garonne !"],
      wrongReplies: ["La bonne réponse est C : la Garonne."],
      source: "FACEBOOK_SYNC",
    }),
    true,
  );
});

test("shouldProbeTriggerFullFetch detects unseen comments at positions #2-#5 even when fingerprint matches", () => {
  // Position #1 is seen and fingerprint matches, but position #3 in top-level is unseen -> MUST fetch
  const hiddenBehindLatest = shouldProbeTriggerFullFetch({
    prevFp: "18:900:35:901",
    topCount: 18,
    topLatestSuffix: "900",
    topLatestSeen: true,
    topRecentIds: [
      { suffix: "900", seen: true },
      { suffix: "899", seen: true },
      { suffix: "898", seen: false },
    ],
    streamCount: 35,
    streamLatestSuffix: "901",
    streamLatestSeen: true,
    streamRecentIds: [
      { suffix: "901", seen: true },
      { suffix: "900", seen: true },
    ],
    loggedCountForMedia: 18,
  });
  assert.equal(hiddenBehindLatest.needsFullFetch, true);

  // Stream feed reveals an unseen comment at position #4 while top-level looks clean -> MUST fetch
  const streamRecentUnseen = shouldProbeTriggerFullFetch({
    prevFp: "18:900:35:901",
    topCount: 18,
    topLatestSuffix: "900",
    topLatestSeen: true,
    topRecentIds: [{ suffix: "900", seen: true }],
    streamCount: 35,
    streamLatestSuffix: "901",
    streamLatestSeen: true,
    streamRecentIds: [
      { suffix: "901", seen: true },
      { suffix: "895", seen: false },
    ],
    loggedCountForMedia: 18,
  });
  assert.equal(streamRecentUnseen.needsFullFetch, true);

  // All recent comments seen and unchanged fingerprint -> skip
  const allSeen = shouldProbeTriggerFullFetch({
    prevFp: "18:900:35:901",
    topCount: 18,
    topLatestSuffix: "900",
    topLatestSeen: true,
    topRecentIds: [
      { suffix: "900", seen: true },
      { suffix: "899", seen: true },
    ],
    streamCount: 35,
    streamLatestSuffix: "901",
    streamLatestSeen: true,
    streamRecentIds: [
      { suffix: "901", seen: true },
      { suffix: "900", seen: true },
    ],
    loggedCountForMedia: 18,
  });
  assert.equal(allSeen.needsFullFetch, false);
});

test("shouldContinueCommentPagination stops on seen/ignored pages unless forceDeepScan is true", () => {
  // Page 1 has 0 unseen comments (remaining comments are already logged or IGNORED) -> MUST STOP
  assert.equal(
    shouldContinueCommentPagination({
      filterMode: "toplevel",
      hasNext: true,
      pageRound: 1,
      unseenTopLevelOnPage: 0,
      unseenAnyOnPage: 0,
      reportedSummaryTotal: 148,
      fetchedCountSoFar: 99,
      loggedCountForMedia: 120,
    }),
    false,
  );

  // Page 1 HAS unseen top-level comments -> continue to page 2
  assert.equal(
    shouldContinueCommentPagination({
      filterMode: "toplevel",
      hasNext: true,
      pageRound: 1,
      unseenTopLevelOnPage: 4,
      unseenAnyOnPage: 4,
    }),
    true,
  );

  // forceDeepScan forces full pagination even when logged count matches summary
  assert.equal(
    shouldContinueCommentPagination({
      filterMode: "toplevel",
      hasNext: true,
      pageRound: 2,
      unseenTopLevelOnPage: 0,
      unseenAnyOnPage: 0,
      forceDeepScan: true,
      reportedSummaryTotal: 148,
      fetchedCountSoFar: 148,
      loggedCountForMedia: 148,
    }),
    true,
  );

  // Stream filter continues past page 1 while unseen items exist up to page 4
  assert.equal(
    shouldContinueCommentPagination({
      filterMode: "stream",
      hasNext: true,
      pageRound: 4,
      unseenTopLevelOnPage: 0,
      unseenAnyOnPage: 3,
    }),
    true,
  );
  assert.equal(
    shouldContinueCommentPagination({
      filterMode: "stream",
      hasNext: true,
      pageRound: 5,
      unseenTopLevelOnPage: 0,
      unseenAnyOnPage: 3,
    }),
    false,
  );

  // Stops when no next page or at maxPages cap
  assert.equal(
    shouldContinueCommentPagination({
      filterMode: "toplevel",
      hasNext: false,
      pageRound: 1,
      unseenTopLevelOnPage: 5,
      unseenAnyOnPage: 5,
      forceDeepScan: true,
    }),
    false,
  );
  assert.equal(
    shouldContinueCommentPagination({
      filterMode: "toplevel",
      hasNext: true,
      pageRound: 12,
      unseenTopLevelOnPage: 5,
      unseenAnyOnPage: 5,
      forceDeepScan: true,
    }),
    false,
  );
});

test("classifyMultiProbeError distinguishes alias syntax errors from missing objects and transient codes", () => {
  assert.equal(
    classifyMultiProbeError(
      400,
      JSON.stringify({ error: { code: 100, message: "(#100) Tried accessing nonexisting field (stream_comments) on node type (PagePost)" } }),
    ),
    "ALIAS_SYNTAX_ERROR",
  );
  assert.equal(
    classifyMultiProbeError(
      400,
      JSON.stringify({ error: { code: 10, message: "(#10) Object does not exist, cannot be loaded due to missing permission" } }),
    ),
    "OBJECT_MISSING",
  );
  assert.equal(
    classifyMultiProbeError(
      400,
      JSON.stringify({ error: { code: 100, message: "Unsupported get request. Object with ID '123' does not exist" } }),
    ),
    "OBJECT_MISSING",
  );
  assert.equal(
    classifyMultiProbeError(400, JSON.stringify({ error: { code: 4, message: "Application request limit reached" } })),
    "TRANSIENT",
  );
  assert.equal(classifyMultiProbeError(503, "Service Unavailable"), "TRANSIENT");
});

test("buildStreamRecentTopLevelChecks ignores sub-comments and Page replies to stop false SCRAPE loops", () => {
  const pageId = "1402910556233593";
  const processed = new Set<string>(["1221_101", "1221_102"]);

  // Stream contains Page sub-replies (never in processedIds) + already-logged top-level comments -> no unseen trigger!
  const checksNoLoop = buildStreamRecentTopLevelChecks(
    [
      { id: "1221_999", isSub: true, fromId: pageId },
      { id: "1221_998", isSub: true },
      { id: "1221_102", isSub: false },
      { id: "1221_101", isSub: false },
    ],
    pageId,
    processed,
  );
  const loopDecision = shouldProbeTriggerFullFetch({
    prevFp: "2:102:4:999",
    topCount: 2,
    topLatestSuffix: "102",
    topLatestSeen: true,
    topRecentIds: [
      { suffix: "102", seen: true },
      { suffix: "101", seen: true },
    ],
    streamCount: 4,
    streamLatestSuffix: "999",
    streamLatestSeen: false,
    streamRecentIds: checksNoLoop,
    loggedCountForMedia: 2,
  });
  assert.equal(loopDecision.needsFullFetch, false);

  // If a missed top-level user comment (isSub: false) appears in stream, it DOES trigger full fetch
  const checksWithUnseenTop = buildStreamRecentTopLevelChecks(
    [
      { id: "1221_999", isSub: true, fromId: pageId },
      { id: "1221_103", isSub: false },
      { id: "1221_102", isSub: false },
    ],
    pageId,
    processed,
  );
  const unseenTopDecision = shouldProbeTriggerFullFetch({
    prevFp: "2:102:4:999",
    topCount: 2,
    topLatestSuffix: "102",
    topLatestSeen: true,
    topRecentIds: [{ suffix: "102", seen: true }],
    streamCount: 4,
    streamLatestSuffix: "999",
    streamLatestSeen: false,
    streamRecentIds: checksWithUnseenTop,
    loggedCountForMedia: 2,
  });
  assert.equal(unseenTopDecision.needsFullFetch, true);
});

test("buildScrapeSummaryMessage reports baseline auto-logged counts cleanly", () => {
  assert.equal(
    buildScrapeSummaryMessage({ newlyQueued: 3, autoLoggedReplied: 0, autoLoggedAdmin: 0, failedCount: 0 }),
    "Queued 3 new unanswered top-level comment(s).",
  );
  assert.equal(
    buildScrapeSummaryMessage({ newlyQueued: 0, autoLoggedReplied: 14, autoLoggedAdmin: 2, failedCount: 1 }),
    "Queued 0 new unanswered top-level comment(s) (baseline-logged 14 already-replied, 2 admin). (1 Reel(s) failed and will retry next cycle)",
  );
});

test("shouldAutoReactivateReel keeps sample demo Reels deactivated in LIVE mode paused", () => {
  assert.equal(
    shouldAutoReactivateReel({
      mediaId: "1402910556233593_122198841021",
      active: false,
      pauseReason: "Sample demo Reel (skipped in LIVE mode)",
      source: "SEED",
      correctOption: "B",
      correctReplies: ["Bravo"],
      wrongReplies: ["Dommage"],
    }),
    false,
  );
});

test("computeNextOffsetRunTimestamp aligns Instagram runs to :15 and :45 all day", () => {
  const t1000 = Date.UTC(2026, 0, 1, 10, 0, 0);
  const t1015 = Date.UTC(2026, 0, 1, 10, 15, 0);
  const t1022 = Date.UTC(2026, 0, 1, 10, 22, 10);
  const t1045 = Date.UTC(2026, 0, 1, 10, 45, 0);
  const t2350 = Date.UTC(2026, 0, 1, 23, 50, 0);

  assert.equal(computeNextOffsetRunTimestamp(t1000, 30, 15), t1015);
  assert.equal(computeNextOffsetRunTimestamp(t1015, 30, 15), t1045);
  assert.equal(computeNextOffsetRunTimestamp(t1022, 30, 15), t1045);
  assert.equal(
    computeNextOffsetRunTimestamp(t1045, 30, 15),
    Date.UTC(2026, 0, 1, 11, 15, 0),
  );
  assert.equal(
    computeNextOffsetRunTimestamp(t2350, 30, 15),
    Date.UTC(2026, 0, 2, 0, 15, 0),
  );

  assert.deepEqual(getUpcomingClockSlots(t1000, 30, 4, 15), [
    Date.UTC(2026, 0, 1, 10, 15, 0),
    Date.UTC(2026, 0, 1, 10, 45, 0),
    Date.UTC(2026, 0, 1, 11, 15, 0),
    Date.UTC(2026, 0, 1, 11, 45, 0),
  ]);
});

test("evaluateUserComment strips colliding decimal-split tokens from both keyword lists", () => {
  // Simulates decimal "0,05" vs wrong "0,10" split on commas so "0" appears in both lists
  const correctKws = ["0", "05", "0,05", "c", "3"];
  const wrongKws = ["0", "10", "0,10", "5", "a", "b", "d"];

  // Comment saying "0,10" must NOT hit "0" as a colliding correct keyword -> must be WRONG
  assert.equal(evaluateUserComment("0,10", "C", correctKws, wrongKws), "WRONG");
  assert.equal(evaluateUserComment("C'est la C", "C", correctKws, wrongKws), "CORRECT");
});

test("matchCatalogReelToCaption links Instagram captions against live and scheduled Reels", () => {
  const catalog = [
    {
      mediaId: "1402910556233593_122127958671492977",
      title:
        "Périmètre d’un carré 🔎 — 225 m² : vous connaissez la surface du terrain, mais il faut retrouver le contour complet. | Question : Quel est le périmètre d’un carré dont l’aire vaut 225 m² ? | Options : A) 45 m | B) 30 m | C) 60 m | D) 75 m | Réponse : C) 60 m",
    },
    {
      mediaId: "1402910556233593_122121116109492977",
      title:
        "La capitale d'Australie 🇦🇺 — Attention au piège classique entre la plus grande ville et le siège du gouvernement. | Question : Quelle est la capitale de l'Australie ? | Options : A) Sydney | B) Melbourne | C) Canberra | D) Perth | Réponse : C) Canberra",
    },
  ];

  const igMatch = matchCatalogReelToCaption(
    "Périmètre d'un carré\n\n225 m² : vous connaissez la surface du terrain, mais il faut retrouver le contour complet. Attention !\n#quizlabdefi #maths",
    catalog,
  );
  assert.ok(igMatch);
  assert.equal(igMatch.reel.mediaId, "1402910556233593_122127958671492977");
  assert.ok(igMatch.score >= 85);
});

test("Instagram identity and owner-reply helpers isolate IG delta state and prevent self-replies", () => {
  assert.equal(getIgDeltaStateKey("180123456789"), "ig:180123456789");

  assert.equal(
    isIgOwnerIdentity({
      fromId: "17841417159320616",
      username: "someone_else",
      igUserId: "17841417159320616",
      igUsername: "quizlabdefi",
    }),
    true,
  );
  assert.equal(
    isIgOwnerIdentity({
      username: "QuizLabDefi",
      igUserId: "17841417159320616",
      igUsername: "quizlabdefi",
    }),
    true,
  );
  assert.equal(
    isIgOwnerIdentity({
      fromId: "999",
      username: "follower_quiz",
      igUserId: "17841417159320616",
      igUsername: "quizlabdefi",
    }),
    false,
  );

  assert.equal(
    hasIgOwnerReplied(
      [{ id: "r1", username: "quizlabdefi", from: { id: "17841417159320616" } }],
      "17841417159320616",
      "quizlabdefi",
    ),
    true,
  );
  assert.equal(
    hasIgOwnerReplied(
      [{ id: "r2", username: "other_user", from: { id: "555" } }],
      "17841417159320616",
      "quizlabdefi",
    ),
    false,
  );
});

test("paginateItems slices items cleanly, clamps out-of-range pages, and handles empty lists", () => {
  const rows = Array.from({ length: 44 }, (_, i) => `c_${i + 1}`);

  const page1 = paginateItems(rows, 1, 25);
  assert.equal(page1.page, 1);
  assert.equal(page1.totalPages, 2);
  assert.equal(page1.totalItems, 44);
  assert.equal(page1.startIndex, 1);
  assert.equal(page1.endIndex, 25);
  assert.equal(page1.items.length, 25);
  assert.equal(page1.items[0], "c_1");

  const page2 = paginateItems(rows, 2, 25);
  assert.equal(page2.page, 2);
  assert.equal(page2.startIndex, 26);
  assert.equal(page2.endIndex, 44);
  assert.equal(page2.items.length, 19);
  assert.equal(page2.items[0], "c_26");

  // Clamping out-of-range pages
  const tooHigh = paginateItems(rows, 99, 25);
  assert.equal(tooHigh.page, 2);
  assert.equal(tooHigh.items.length, 19);

  const tooLow = paginateItems(rows, 0, 25);
  assert.equal(tooLow.page, 1);

  // Empty array
  const empty = paginateItems([], 3, 25);
  assert.equal(empty.page, 1);
  assert.equal(empty.totalPages, 1);
  assert.equal(empty.totalItems, 0);
  assert.equal(empty.startIndex, 0);
  assert.equal(empty.endIndex, 0);
  assert.deepEqual(empty.items, []);
});

test("selectReelsToProbe skips old archive reels when maxDeltaProbePerCycle equals alwaysProbeNewest", () => {
  const ids = Array.from({ length: 120 }, (_, i) => `1402910556233593_${2000 - i}`);
  const { reelsToProbe, nextCursor } = selectReelsToProbe(ids, 30, 30, 0);
  assert.equal(reelsToProbe.length, 30);
  assert.equal(reelsToProbe[0], "1402910556233593_2000");
  assert.equal(reelsToProbe[29], "1402910556233593_1971");
  assert.equal(nextCursor, 0);
});

test("shouldProbeTriggerFullFetch skips old/ignored comments and bot reply stream bumps when recent probe IDs are seen", () => {
  // First scan where topCount > loggedCountForMedia (due to deleted/ignored older comments),
  // but all 5 recent top-level comments are already in processedIds -> skip full scrape!
  const firstScanAllSeen = shouldProbeTriggerFullFetch({
    prevFp: undefined,
    topCount: 12,
    topLatestSuffix: "505",
    topLatestSeen: true,
    topRecentIds: [
      { suffix: "505", seen: true },
      { suffix: "504", seen: true },
      { suffix: "503", seen: true },
    ],
    streamCount: 20,
    streamLatestSuffix: "506",
    streamLatestSeen: false,
    streamRecentIds: [{ suffix: "505", seen: true }],
    loggedCountForMedia: 10,
  });
  assert.equal(firstScanAllSeen.needsFullFetch, false);

  // Bot replied to a comment (+1 streamCount) or user comment was IGNORED (+1 topCount within probe window)
  // and all recent probed IDs are already seen in DB -> do NOT re-scrape!
  const afterIgnoreOrBotReply = shouldProbeTriggerFullFetch({
    prevFp: "12:505:20:506",
    topCount: 13,
    topLatestSuffix: "507",
    topLatestSeen: true,
    topRecentIds: [
      { suffix: "507", seen: true },
      { suffix: "505", seen: true },
    ],
    streamCount: 22,
    streamLatestSuffix: "508",
    streamLatestSeen: false,
    streamRecentIds: [{ suffix: "507", seen: true }],
    loggedCountForMedia: 13,
  });
  assert.equal(afterIgnoreOrBotReply.needsFullFetch, false);
});

test("description-only IG matching & mergeInstagramLinkFields link new Reels without wiping existing links", () => {
  const catalog = [
    {
      mediaId: "1402910556233593_122127958671492977",
      title:
        "Périmètre d’un carré 🔎 — 225 m² : vous connaissez la surface du terrain, mais il faut retrouver le contour complet. | Question : Quel est le périmètre ? | Options : A) 45 m | B) 30 m | C) 60 m | D) 75 m",
      updatedAt: "2026-12-24T10:00:00.000Z",
    },
    {
      mediaId: "AUTO_SYNC_REEL_ID_260",
      title:
        "Les fleuves du Sud-Ouest 🗺️ — De la Ville rose au pays du pastel. | Question : Quel fleuve traverse Toulouse ? | Réponse : C) La Garonne",
      updatedAt: "2026-12-24T11:00:00.000Z",
    },
  ];

  // Live FB Reel with matching description matches strictly on description
  const match = matchCatalogReelToCaption(
    "Périmètre d’un carré 🔎 — 225 m² : vous connaissez la surface du terrain, mais il faut retrouver le contour complet.\n#maths",
    [catalog[0]],
    undefined,
    { descriptionOnly: true },
  );
  assert.ok(match);
  assert.equal(match.reel.mediaId, "1402910556233593_122127958671492977");
  assert.ok(match.score >= 90);

  // When descriptionOnly is true, matching only on unrelated Question words is prevented
  const questionOnlyNonMatch = matchCatalogReelToCaption(
    "Quel fleuve traverse Toulouse ?",
    [catalog[1]],
    undefined,
    { descriptionOnly: true },
  );
  assert.equal(questionOnlyNonMatch, null);

  // Existing igMediaId is never overwritten by mergeInstagramLinkFields
  const existingTarget: {
    igMediaId?: string;
    igPermalink?: string;
    igMatchedScore?: number;
  } = {
    igMediaId: "180111222333",
    igPermalink: "https://www.instagram.com/reel/keep/",
    igMatchedScore: 100,
  };
  mergeInstagramLinkFields(existingTarget, {
    igMediaId: "180999999999",
    igPermalink: "https://www.instagram.com/reel/other/",
  });
  assert.equal(existingTarget.igMediaId, "180111222333");
  assert.equal(existingTarget.igPermalink, "https://www.instagram.com/reel/keep/");

  // Empty target receives source igMediaId cleanly
  const emptyTarget: { igMediaId?: string; igMatchedScore?: number } = {};
  mergeInstagramLinkFields(emptyTarget, { igMediaId: "180444555666", igMatchedScore: 96 });
  assert.equal(emptyTarget.igMediaId, "180444555666");
  assert.equal(emptyTarget.igMatchedScore, 96);
});

test("selectInstagramSyncCandidates puts live unlinked FB Reels first and omits old archive unless requested", () => {
  const reels = Array.from({ length: 60 }, (_, i) => ({
    mediaId: `1402910556233593_${3000 - i}`,
    igMediaId: i === 0 ? "180000000000" : undefined,
    updatedAt: "2026-12-24T00:00:00.000Z",
  }));
  reels.push({
    mediaId: "AUTO_SYNC_REEL_ID_261",
    igMediaId: undefined,
    updatedAt: "2026-12-24T01:00:00.000Z",
  });

  const fast = selectInstagramSyncCandidates(reels, { includeOldArchive: false, recentLiveLimit: 10 });
  assert.equal(fast.liveUnlinked.length, 10);
  // First element (already IG-linked) is skipped; next newest 10 live Reels are included
  assert.equal(fast.liveUnlinked[0].mediaId, "1402910556233593_2999");
  assert.equal(fast.placeholderUnlinked.length, 1);

  const deep = selectInstagramSyncCandidates(reels, { includeOldArchive: true, recentLiveLimit: 10 });
  assert.equal(deep.liveUnlinked.length, 59);
});

test("getInstagramSyncStrategy scrapes all IG media on first run and switches to incremental new-post matching afterwards", () => {
  // First run (igInitialSyncCompleted false, or 0 links so far) -> full scrape
  const initial = getInstagramSyncStrategy({
    igInitialSyncCompleted: false,
    knownIgLinkedCount: 38,
  });
  assert.equal(initial.isFullSync, true);
  assert.equal(initial.stopWhenKnown, false);
  assert.equal(initial.maxPages, 50);
  assert.equal(initial.includeOldArchiveCandidates, true);

  // Subsequent runs after initial sync is done -> fast incremental fetch stopping at known IG ID
  const incremental = getInstagramSyncStrategy({
    igInitialSyncCompleted: true,
    knownIgLinkedCount: 364,
  });
  assert.equal(incremental.isFullSync, false);
  assert.equal(incremental.stopWhenKnown, true);
  assert.equal(incremental.maxPages, 3);
  assert.equal(incremental.pageSize, 25);
  assert.equal(incremental.includeOldArchiveCandidates, true);

  // Manual Full IG Rescan forces full scrape even after initial sync completed
  const forced = getInstagramSyncStrategy({
    igInitialSyncCompleted: true,
    knownIgLinkedCount: 364,
    forceDeepScan: true,
  });
  assert.equal(forced.isFullSync, true);
  assert.equal(forced.stopWhenKnown, false);
});

test("filterReelsCatalog filters IG Unlinked Reels and hides them once IG Media ID is linked", () => {
  const catalog = [
    {
      mediaId: "1402910556233593_122127643383492977",
      igMediaId: "180123456789",
      title: "Already linked IG Reel",
      correctKeywords: ["balzac"],
      active: true,
      updatedAt: "2026-12-24T00:00:00.000Z",
    },
    {
      mediaId: "1402910556233593_122127643383492978",
      igMediaId: undefined,
      title: "Unlinked live FB Reel",
      correctKeywords: ["paris"],
      active: true,
      updatedAt: "2026-12-24T00:00:00.000Z",
    },
    {
      mediaId: "AUTO_SYNC_REEL_ID_265",
      igMediaId: "",
      title: "Unlinked scheduled Reel",
      correctKeywords: ["tokyo"],
      active: true,
      updatedAt: "2026-12-24T00:00:00.000Z",
    },
  ];

  const unlinkedBefore = filterReelsCatalog(catalog, "ig_unlinked");
  assert.deepEqual(
    unlinkedBefore.map((r) => r.mediaId),
    ["AUTO_SYNC_REEL_ID_265", "1402910556233593_122127643383492978"],
  );

  // Once the Reel receives an igMediaId, it disappears from IG Unlinked and appears in IG Linked
  catalog[1].igMediaId = "180999888777";
  const unlinkedAfter = filterReelsCatalog(catalog, "ig_unlinked");
  assert.deepEqual(
    unlinkedAfter.map((r) => r.mediaId),
    ["AUTO_SYNC_REEL_ID_265"],
  );

  const linkedAfter = filterReelsCatalog(catalog, "instagram");
  assert.deepEqual(
    linkedAfter.map((r) => r.mediaId),
    ["1402910556233593_122127643383492978", "1402910556233593_122127643383492977"],
  );
});


