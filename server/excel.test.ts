import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { buildExcelWorkbookBuffer, normalizeVerdict, parseWorkbookBuffer } from "./excel";
import { isAutoSyncPlaceholder } from "../src/shared/quizEvaluator";

function makeWorkbookBuffer(sheets: Record<string, Array<Array<string | number | Date>>>): Buffer {
  const wb = XLSX.utils.book_new();
  for (const [name, aoa] of Object.entries(sheets)) {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

describe("Excel Import/Export exact sheet compatibility", () => {
  it("parses exact user headers for Feuille 1 and Processed_Comments including AUTO_SYNC_REEL_ID_259 and IGNORE", () => {
    const buf = makeWorkbookBuffer({
      "Feuille 1": [
        [
          "Media ID",
          "Reel Title",
          "Correct Option",
          "Correct Reply",
          "Wrong Reply",
          "Correct Keywords",
          "Wrong Keywords",
          "Active (YES or NO)",
          "Views",
        ],
        [
          "AUTO_SYNC_REEL_ID_259",
          "Défi Géographie — Question : Quelle est la capitale du Japon ? | A: Osaka | B: Tokyo",
          "B",
          "Bravo ! C'est bien Tokyo.",
          "Raté, c'était Tokyo (B).",
          "tokyo, b, 2",
          "osaka, a, 1",
          "YES",
          "",
        ],
        [
          "AUTO_SYNC_REEL_ID_259",
          "Défi Géographie — Question : Quelle est la capitale du Japon ? | A: Osaka | B: Tokyo",
          "B",
          "Exactement, Tokyo !",
          "Non, la réponse est Tokyo.",
          "tokyo, capitale",
          "osaka",
          "YES",
          "",
        ],
        [
          "1402910556233593_122198841021",
          "Mont Blanc — Question : Altitude du Mont Blanc ?",
          "option b",
          "Bien vu, 4805 m !",
          "Pas cette fois, c'est B.",
          "4805, 4807, b",
          "3800, a, c",
          "NON",
          "12\u00A0450",
        ],
      ],
      Processed_Comments: [
        [
          "Comment ID",
          "Media ID",
          "User Name",
          "User Comment",
          "Verdict (PENDING, IGNORE, WRONG (AI), CORRECT (AI), WRONG (SHEET), CORRECT (SHEET))",
          "Timestamp",
        ],
        [
          "c_1001",
          "1402910556233593_122198841021",
          "Karim",
          "🔥🔥🔥",
          "IGNORE",
          new Date("2026-12-20T10:15:00.000Z"),
        ],
        [
          "c_1002",
          "1402910556233593_122198841021",
          "Nadia",
          "B Tokyo",
          "CORRECT (AI)",
          "2026-12-20T10:16:00.000Z",
        ],
        [
          "c_1003",
          "1402910556233593_122198841021",
          "Lucas",
          "Osaka",
          "WRONG (SHEET)",
          46376.5,
        ],
      ],
    });

    const parsed = parseWorkbookBuffer(buf);
    assert.deepEqual(parsed.sheetsFound, ["Feuille 1", "Processed_Comments"]);
    assert.equal(parsed.reels.length, 2);

    const placeholder = parsed.reels.find((r) => r.mediaId === "AUTO_SYNC_REEL_ID_259");
    assert.ok(placeholder, "Expected AUTO_SYNC_REEL_ID_259 placeholder to be preserved");
    assert.equal(isAutoSyncPlaceholder(placeholder.mediaId), true);
    assert.equal(placeholder.correctReplies.length, 2);
    assert.equal(placeholder.wrongReplies.length, 2);
    assert.equal(placeholder.active, true);
    assert.equal(placeholder.views, null);
    assert.ok(placeholder.correctKeywords.includes("capitale"));

    const live = parsed.reels.find((r) => r.mediaId === "1402910556233593_122198841021");
    assert.ok(live);
    assert.equal(isAutoSyncPlaceholder(live.mediaId), false);
    assert.equal(live.correctOption, "B");
    assert.equal(live.active, false);
    assert.equal(live.views, 12450);

    assert.equal(parsed.comments.length, 3);
    assert.equal(parsed.comments[0].verdict, "IGNORED");
    assert.equal(parsed.comments[0].timestamp, "2026-12-20T10:15:00.000Z");
    assert.equal(parsed.comments[1].verdict, "CORRECT (AI)");
    assert.equal(parsed.comments[2].verdict, "WRONG (SHEET)");
    assert.match(parsed.comments[2].timestamp, /^\d{4}-\d{2}-\d{2}T/);
  });

  it("handles CSV/single-sheet Processed_Comments uploads without confusing it with Feuille 1", () => {
    const buf = makeWorkbookBuffer({
      Processed_Comments: [
        ["Comment ID", "Media ID", "User Name", "User Comment", "Verdict", "Timestamp"],
        ["c_2001", "1402910556233593_999", "Alex", "B", "PENDING", "2026-12-21T08:00:00Z"],
        ["c_2002", "1402910556233593_999", "Sara", "lol", "ignore", "2026-12-21T08:01:00Z"],
      ],
    });

    const parsed = parseWorkbookBuffer(buf);
    assert.equal(parsed.reels.length, 0);
    assert.equal(parsed.comments.length, 2);
    assert.equal(parsed.comments[0].verdict, "PENDING");
    assert.equal(parsed.comments[1].verdict, "IGNORED");
  });

  it("keeps distinct placeholder Reels separate even if they reuse the same AUTO_SYNC_REEL_ID", () => {
    const buf = makeWorkbookBuffer({
      "Feuille 1": [
        ["Media ID", "Reel Title", "Correct Option", "Correct Reply", "Wrong Reply", "Correct Keywords", "Wrong Keywords", "Active (YES or NO)", "Views"],
        ["AUTO_SYNC_REEL_ID_259", "Question 1 — Capitale du Maroc ?", "A", "Oui Rabat", "Non Rabat", "rabat", "casa", "YES", ""],
        ["AUTO_SYNC_REEL_ID_259", "Question 2 — Plus grand désert ?", "C", "Oui Sahara", "Non Sahara", "sahara", "gobi", "YES", ""],
      ],
    });

    const parsed = parseWorkbookBuffer(buf);
    assert.equal(parsed.reels.length, 2);
    assert.equal(parsed.reels[0].title, "Question 1 — Capitale du Maroc ?");
    assert.equal(parsed.reels[1].title, "Question 2 — Plus grand désert ?");
  });

  it("round-trips exported workbook with exact headers and IGNORE verdict", () => {
    const out = buildExcelWorkbookBuffer(
      [
        {
          mediaId: "AUTO_SYNC_REEL_ID_259",
          title: "Test Quiz",
          correctOption: "C",
          correctReplies: ["Bravo C !"],
          wrongReplies: ["C'était C."],
          correctKeywords: ["paris", "c"],
          wrongKeywords: ["lyon", "a"],
          active: true,
          views: 1500,
          updatedAt: "2026-12-23T00:00:00.000Z",
          source: "MANUAL",
        },
      ],
      [
        {
          commentId: "c_1",
          mediaId: "1402910556233593_1",
          userName: "Amine",
          userComment: "🔥🔥",
          verdict: "IGNORED",
          timestamp: "2026-12-23T00:00:00.000Z",
        },
      ],
      true,
    );

    const wb = XLSX.read(out, { type: "buffer" });
    const mainRows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets["Feuille 1"], { header: 1 });
    assert.equal(mainRows[0][7], "Active (YES or NO)");

    const commentRows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets["Processed_Comments"], { header: 1 });
    assert.equal(
      commentRows[0][4],
      "Verdict (PENDING, IGNORE, WRONG (AI), CORRECT (AI), WRONG (SHEET), CORRECT (SHEET))",
    );
    assert.equal(commentRows[1][4], "IGNORE");

    const reparsed = parseWorkbookBuffer(out);
    assert.equal(reparsed.reels[0].mediaId, "AUTO_SYNC_REEL_ID_259");
    assert.equal(reparsed.comments[0].verdict, "IGNORED");
    assert.equal(normalizeVerdict("IGNORE"), "IGNORED");
  });

  it("imports headerless rows starting with AUTO_SYNC without losing the first row", () => {
    const buf = makeWorkbookBuffer({
      "Feuille 1": [
        [
          "AUTO_SYNC_REEL_ID_253",
          "Les golfes du Nord — Question : Quel pays est séparé de la Suède ?",
          "D",
          "Reply 1",
          "Wrong 1",
          "finlande, d",
          "norvege, b",
          "YES",
          "",
        ],
        [
          "AUTO_SYNC_REEL_ID_253",
          "Les golfes du Nord — Question : Quel pays est séparé de la Suède ?",
          "D",
          "Reply 2",
          "Wrong 2",
          "finlande, d",
          "norvege, b",
          "YES",
          "",
        ],
      ],
    });
    const parsed = parseWorkbookBuffer(buf);
    assert.equal(parsed.reels.length, 1);
    assert.equal(parsed.reels[0].mediaId, "AUTO_SYNC_REEL_ID_253");
    assert.deepEqual(parsed.reels[0].correctReplies, ["Reply 1", "Reply 2"]);
    assert.deepEqual(parsed.reels[0].wrongReplies, ["Wrong 1", "Wrong 2"]);
  });

  it("parses Réponse : C variants accurately and pauses Reels with no explicit official answer", () => {
    const buf = makeWorkbookBuffer({
      "Feuille 1": [
        ["Media ID", "Reel Title", "Correct Option", "Correct Reply", "Wrong Reply", "Correct Keywords", "Wrong Keywords", "Active (YES or NO)", "Views"],
        ["1402910556233593_122129098305492977", "Test C — Quelle option ? | Réponse : C) Exact", "C) Exact", "Bravo C !", "C'était C.", "c, exact", "a, b, d", "YES", ""],
        ["1402910556233593_122129098305000001", "Choisis l'option A, B, C ou D en commentaire !", "", "Oui", "Non", "", "", "YES", ""],
      ],
    });
    const parsed = parseWorkbookBuffer(buf);
    assert.equal(parsed.reels.length, 2);
    const reelC = parsed.reels.find((r) => r.mediaId === "1402910556233593_122129098305492977");
    assert.ok(reelC);
    assert.equal(reelC.correctOption, "C");
    assert.equal(reelC.active, true);

    const missing = parsed.reels.find((r) => r.mediaId === "1402910556233593_122129098305000001");
    assert.ok(missing);
    assert.equal(missing.active, false);
    assert.equal(missing.manuallyPaused, false);
    assert.equal(missing.pauseReason, "Missing official answer (A/B/C/D)");

    // Explicit NO sets manuallyPaused=true and pauseReason="Marked NO in Excel"
    const bufNo = makeWorkbookBuffer({
      "Feuille 1": [
        ["Media ID", "Reel Title", "Correct Option", "Correct Reply", "Wrong Reply", "Correct Keywords", "Wrong Keywords", "Active (YES or NO)", "Views"],
        ["1402910556233593_122129098305000002", "Test NO", "A", "Oui A", "Non A", "a", "b", "NO", ""],
      ],
    });
    const parsedNo = parseWorkbookBuffer(bufNo);
    assert.equal(parsedNo.reels[0].active, false);
    assert.equal(parsedNo.reels[0].manuallyPaused, true);
    assert.equal(parsedNo.reels[0].pauseReason, "Marked NO in Excel");
  });

  it("forces text format (@) on exported ID cells and preserves 18-digit IDs across blank rows", () => {
    const longMediaId = "1402910556233593_122129098305492977";
    const longCommentId = "122129098305492977_987654321012345678";
    const out = buildExcelWorkbookBuffer(
      [
        {
          mediaId: longMediaId,
          title: "Quiz long ID",
          correctOption: "C",
          correctReplies: ["Bravo C !"],
          wrongReplies: ["C'était C."],
          correctKeywords: ["c"],
          wrongKeywords: ["a", "b", "d"],
          active: true,
          views: 420,
          updatedAt: "2026-12-23T00:00:00.000Z",
          source: "MANUAL",
        },
      ],
      [
        {
          commentId: longCommentId,
          mediaId: longMediaId,
          userName: "Sonia",
          userComment: "C",
          verdict: "REPLY_ERROR",
          timestamp: "2026-12-23T00:00:00.000Z",
        },
      ],
      true,
    );

    const wb = XLSX.read(out, { type: "buffer", cellNF: true });
    const mainIdCell = wb.Sheets["Feuille 1"]["A2"];
    assert.equal(mainIdCell.t, "s");
    assert.equal(mainIdCell.z, "@");
    assert.equal(mainIdCell.v, longMediaId);

    const commentIdCell = wb.Sheets["Processed_Comments"]["A2"];
    const commentMediaCell = wb.Sheets["Processed_Comments"]["B2"];
    assert.equal(commentIdCell.t, "s");
    assert.equal(commentIdCell.z, "@");
    assert.equal(commentIdCell.v, longCommentId);
    assert.equal(commentMediaCell.t, "s");
    assert.equal(commentMediaCell.z, "@");
    assert.equal(commentMediaCell.v, longMediaId);

    // Also test blank row before data row so readCellIdFromSheet aligns row index properly
    const withBlankRow = makeWorkbookBuffer({
      Processed_Comments: [
        ["Comment ID", "Media ID", "User Name", "User Comment", "Verdict", "Timestamp"],
        ["", "", "", "", "", ""],
        ["122129098305492977_111111111111111111", longMediaId, "Karim", "C", "REPLY_ERROR", "2026-12-23T01:00:00.000Z"],
      ],
    });
    const parsedBlank = parseWorkbookBuffer(withBlankRow);
    assert.equal(parsedBlank.comments.length, 1);
    assert.equal(parsedBlank.comments[0].commentId, "122129098305492977_111111111111111111");
    assert.equal(parsedBlank.comments[0].mediaId, longMediaId);
  });

  it("produces compressed PK OOXML workbook and strips illegal XML control chars and non-finite views", () => {
    const out = buildExcelWorkbookBuffer(
      [
        {
          mediaId: "1402910556233593_122127643383492977",
          title: "Quiz\u0000 avec contrôle\u000B et emoji 📚",
          correctOption: "B",
          correctReplies: ["Bravo\u0007 !"],
          wrongReplies: ["Raté\u001F !"],
          correctKeywords: ["b"],
          wrongKeywords: ["a"],
          active: true,
          views: Number.NaN,
          updatedAt: "2026-12-24T00:00:00.000Z",
          source: "IMPORT",
        },
      ],
      [
        {
          commentId: "122127643383492977_999999999999999999",
          mediaId: "1402910556233593_122127643383492977",
          userName: "Test\u0008User",
          userComment: "Réponse B\u000C",
          verdict: "CORRECT (AI)",
          timestamp: "2026-12-24T00:01:00.000Z",
        },
      ],
      true,
    );

    assert.equal(Buffer.isBuffer(out), true);
    assert.equal(out[0], 0x50);
    assert.equal(out[1], 0x4b);
    assert.equal(out[2], 0x03);
    assert.equal(out[3], 0x04);

    const parsed = parseWorkbookBuffer(out);
    assert.equal(parsed.reels.length, 1);
    assert.equal(parsed.reels[0].title, "Quiz avec contrôle et emoji 📚");
    assert.equal(parsed.reels[0].views, null);
    assert.equal(parsed.comments.length, 1);
    assert.equal(parsed.comments[0].userName, "TestUser");
    assert.equal(parsed.comments[0].userComment, "Réponse B");
  });
});

