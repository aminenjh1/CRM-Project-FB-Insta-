import * as XLSX from "xlsx";
import type { CorrectLetter, ProcessedCommentRecord, ReelRecord } from "../src/shared/types";
import {
  buildCorrectTemplates,
  buildWrongTemplates,
  extractCaptionDeclaredAnswer,
  extractExplicitCorrectLetter,
  isAutoSyncPlaceholder,
  normalizeFacebookIdString,
  parseKeywords,
  sanitizeSpreadsheetCell,
} from "../src/shared/quizEvaluator";

export interface ExcelImportResult {
  reelsImported: number;
  reelsUpdated: number;
  commentsImported: number;
  sheetsFound: string[];
  reels: ReelRecord[];
  comments: ProcessedCommentRecord[];
}

export function normalizeVerdict(val: unknown): string {
  const raw = String(val ?? "").trim();
  if (!raw) return "PENDING";
  const upper = raw.toUpperCase().replace(/\s+/g, " ");
  if (upper === "IGNORE" || upper === "IGNORED") return "IGNORED";
  return upper;
}

function normalizeHeader(val: unknown): string {
  return String(val ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\([^)]*\)/g, "") // ignore "(YES or NO)" or "(PENDING, IGNORE, ...)"
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function normalizeLetter(val: unknown, titleFallback?: string): { letter: CorrectLetter; explicit: boolean } {
  const fromCell = extractExplicitCorrectLetter(val);
  if (fromCell) return { letter: fromCell, explicit: true };
  if (titleFallback) {
    const fromTitle = extractCaptionDeclaredAnswer(titleFallback);
    if (fromTitle) return { letter: fromTitle, explicit: true };
  }
  return { letter: "B", explicit: false };
}

function parseActiveStatus(val: unknown): { active: boolean; explicitlyInactive: boolean } {
  const s = String(val ?? "YES").trim().toUpperCase();
  if (s === "NO" || s === "NON" || s === "N" || s === "FALSE" || s === "0" || s === "INACTIVE") {
    return { active: false, explicitlyInactive: true };
  }
  return { active: true, explicitlyInactive: false };
}

function parseViews(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  if (typeof val === "number") {
    return Number.isFinite(val) && val >= 0 ? Math.round(val) : null;
  }
  // Handle French non-breaking spaces, regular spaces, and comma/dot thousands separators
  const cleaned = String(val).replace(/[\s\u00A0\u202F,]/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

function formatCellId(val: unknown): string {
  return normalizeFacebookIdString(val);
}

function formatTimestamp(val: unknown, fallbackIso: string): string {
  if (val === null || val === undefined || val === "") return fallbackIso;
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString();
  }
  if (typeof val === "number" && Number.isFinite(val) && val > 20000 && val < 80000) {
    // Excel serial date (days since 1899-12-30)
    const utcMs = Math.round((val - 25569) * 86400 * 1000);
    const d = new Date(utcMs);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  const str = String(val).trim();
  if (!str) return fallbackIso;
  const parsed = Date.parse(str);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toISOString();
  }
  return str;
}

function readSheetRows(sheet: XLSX.WorkSheet): unknown[][] {
  return XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: "",
    raw: true,
    blankrows: true,
  });
}

function readCellIdFromSheet(sheet: XLSX.WorkSheet, rowIdx: number, colIdx: number, fallback: unknown): string {
  // Prefer raw string value (.v) if text, or formatted text (.w) if non-scientific so 18-digit IDs don't lose precision
  const addr = XLSX.utils.encode_cell({ r: rowIdx, c: colIdx });
  const cell = sheet[addr] as XLSX.CellObject | undefined;
  if (cell) {
    if (cell.t === "s" && typeof cell.v === "string") {
      return normalizeFacebookIdString(cell.v);
    }
    if (typeof cell.w === "string" && /^\d{10,}$/.test(cell.w.replace(/[\s\u00A0,]/g, ""))) {
      return cell.w.replace(/[\s\u00A0,]/g, "");
    }
    if (cell.v !== undefined && cell.v !== null) {
      return normalizeFacebookIdString(cell.v);
    }
  }
  return formatCellId(fallback);
}

function isCommentsHeaderRow(row: unknown[]): boolean {
  const joined = row.map(normalizeHeader);
  return joined.some((h) => h === "comment id") && joined.some((h) => h === "user comment" || h === "verdict");
}

function isReelsHeaderRow(row: unknown[]): boolean {
  const joined = row.map(normalizeHeader);
  return (
    joined.some((h) => h === "media id") &&
    joined.some((h) => h === "reel title" || h === "correct option" || h === "correct reply")
  );
}

function findHeaderRowIndex(rows: unknown[][], matcher: (r: unknown[]) => boolean): number {
  const limit = Math.min(rows.length, 5);
  for (let i = 0; i < limit; i++) {
    if (Array.isArray(rows[i]) && matcher(rows[i])) return i;
  }
  return -1;
}

function buildColumnMap(
  headerRow: unknown[] | null,
  aliases: Record<string, string[]>,
  defaults: Record<string, number>,
): Record<string, number> {
  const map: Record<string, number> = { ...defaults };
  if (!headerRow) return map;
  const normalized = headerRow.map(normalizeHeader);
  for (const [field, names] of Object.entries(aliases)) {
    const idx = normalized.findIndex((h) => names.includes(h));
    if (idx !== -1) map[field] = idx;
  }
  return map;
}

function buildWorkbookFromBuffer(buffer: Buffer): XLSX.WorkBook {
  const isZipXlsx = buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b; // "PK"
  const isOleXls = buffer.length >= 2 && buffer[0] === 0xd0 && buffer[1] === 0xcf; // OLE2
  if (isZipXlsx || isOleXls) {
    return XLSX.read(buffer, { type: "buffer", cellDates: true });
  }
  const text = buffer.toString("utf8").replace(/^\uFEFF/, "");
  const firstLine = text.split(/\r?\n/, 1)[0] || "";
  if (firstLine.includes("\t")) {
    const aoa = text
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .map((line) => line.split("\t"));
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    XLSX.utils.book_append_sheet(wb, ws, "Feuille 1");
    return wb;
  }
  return XLSX.read(text, { type: "string", cellDates: true });
}

export function parseWorkbookBuffer(buffer: Buffer): ExcelImportResult {
  const workbook = buildWorkbookFromBuffer(buffer);
  const sheetsFound = workbook.SheetNames;

  // Identify main ("Feuille 1") and log ("Processed_Comments") sheets by name or header signature
  let mainSheetName: string | undefined =
    sheetsFound.find((n) => n.trim().toLowerCase() === "feuille 1") ||
    sheetsFound.find((n) => n.trim().toLowerCase() === "sheet1") ||
    sheetsFound.find((n) => n.trim().toLowerCase().includes("reel"));

  let logSheetName: string | undefined = sheetsFound.find(
    (n) =>
      n.trim().toLowerCase() === "processed_comments" ||
      n.trim().toLowerCase() === "processed comments" ||
      n.trim().toLowerCase().includes("comment"),
  );

  // Header-signature fallback (handles renamed sheets or CSV-only Processed_Comments uploads)
  for (const name of sheetsFound) {
    const ws = workbook.Sheets[name];
    if (!ws) continue;
    const rows = readSheetRows(ws);
    if (!logSheetName && findHeaderRowIndex(rows, isCommentsHeaderRow) !== -1) {
      logSheetName = name;
    } else if (!mainSheetName && findHeaderRowIndex(rows, isReelsHeaderRow) !== -1) {
      mainSheetName = name;
    }
  }

  // Fallback to first sheet as main only if it isn't the comments sheet
  if (!mainSheetName && sheetsFound.length > 0 && sheetsFound[0] !== logSheetName) {
    mainSheetName = sheetsFound[0];
  }

  const groupedReels = new Map<string, ReelRecord>();
  const nowIso = new Date().toISOString();

  if (mainSheetName && mainSheetName !== logSheetName && workbook.Sheets[mainSheetName]) {
    const rows = readSheetRows(workbook.Sheets[mainSheetName]);
    const headerIdx = findHeaderRowIndex(rows, isReelsHeaderRow);
    const firstCell = rows.length > 0 && Array.isArray(rows[0]) ? formatCellId(rows[0][0]) : "";
    const row0IsData =
      /^AUTO_SYNC/i.test(firstCell) || /^\d+_\d+$/.test(firstCell);
    const startIdx = headerIdx !== -1 ? headerIdx + 1 : row0IsData ? 0 : 1;
    const cols = buildColumnMap(
      headerIdx !== -1 ? rows[headerIdx] : null,
      {
        mediaId: ["media id", "id media", "reel id", "id"],
        igMediaId: ["ig media id", "instagram media id", "instagram id", "ig id"],
        title: ["reel title", "title", "titre", "quiz title", "question"],
        correctOption: ["correct option", "option", "bonne reponse", "answer"],
        correctReply: ["correct reply", "reponse correcte"],
        wrongReply: ["wrong reply", "reponse fausse", "incorrect reply"],
        correctKeywords: ["correct keywords", "mots cles corrects", "correct kw"],
        wrongKeywords: ["wrong keywords", "mots cles faux", "wrong kw"],
        active: ["active", "actif", "enabled", "status"],
        views: ["views", "vues", "total views"],
      },
      {
        mediaId: 0,
        igMediaId: -1,
        title: 1,
        correctOption: 2,
        correctReply: 3,
        wrongReply: 4,
        correctKeywords: 5,
        wrongKeywords: 6,
        active: 7,
        views: 8,
      },
    );

    for (let i = startIdx; i < rows.length; i++) {
      const row = rows[i];
      if (!Array.isArray(row) || row.length === 0) continue;

      const mediaId = readCellIdFromSheet(
        workbook.Sheets[mainSheetName],
        i,
        cols.mediaId,
        row[cols.mediaId],
      );
      const igMediaId =
        cols.igMediaId >= 0
          ? readCellIdFromSheet(
              workbook.Sheets[mainSheetName],
              i,
              cols.igMediaId,
              row[cols.igMediaId],
            )
          : "";
      const title = String(row[cols.title] ?? "").trim();
      if (!mediaId && !title) continue;

      const parsedOpt = normalizeLetter(row[cols.correctOption], title);
      const correctOption = parsedOpt.letter;
      const correctReply = String(row[cols.correctReply] ?? "").trim();
      const wrongReply = String(row[cols.wrongReply] ?? "").trim();
      const correctKws = parseKeywords(String(row[cols.correctKeywords] ?? ""));
      const wrongKws = parseKeywords(String(row[cols.wrongKeywords] ?? ""));
      const { active: rowActive, explicitlyInactive } = parseActiveStatus(row[cols.active]);
      // Never auto-enable a Reel whose official answer letter is missing across the table
      const active = parsedOpt.explicit ? rowActive : false;
      const pauseReason = explicitlyInactive
        ? "Marked NO in Excel"
        : !parsedOpt.explicit
          ? "Missing official answer (A/B/C/D)"
          : undefined;
      const views = parseViews(row[cols.views]);

      const groupKey = isAutoSyncPlaceholder(mediaId)
        ? `${mediaId || `AUTO_SYNC_${i}`}||${title.substring(0, 80).toLowerCase()}`
        : mediaId;

      const existing = groupedReels.get(groupKey);
      if (!existing) {
        groupedReels.set(groupKey, {
          mediaId: mediaId || `AUTO_SYNC_ROW_${i}`,
          ...(igMediaId ? { igMediaId } : {}),
          title: title || `Quiz ${mediaId}`,
          correctOption,
          correctReplies: correctReply ? [correctReply] : [],
          wrongReplies: wrongReply ? [wrongReply] : [],
          correctKeywords: [...new Set(correctKws)],
          wrongKeywords: [...new Set(wrongKws)],
          active,
          manuallyPaused: explicitlyInactive,
          pauseReason,
          views,
          updatedAt: nowIso,
          source: "IMPORT",
        });
      } else {
        if (!existing.igMediaId && igMediaId) {
          existing.igMediaId = igMediaId;
        }
        if (explicitlyInactive) {
          existing.active = false;
          existing.manuallyPaused = true;
          existing.pauseReason = "Marked NO in Excel";
        }
        if (parsedOpt.explicit) {
          existing.correctOption = parsedOpt.letter;
          if (rowActive && !existing.manuallyPaused) {
            existing.active = true;
            existing.pauseReason = undefined;
          }
        }
        if (correctReply && !existing.correctReplies.includes(correctReply) && existing.correctReplies.length < 10) {
          existing.correctReplies.push(correctReply);
        }
        if (wrongReply && !existing.wrongReplies.includes(wrongReply) && existing.wrongReplies.length < 10) {
          existing.wrongReplies.push(wrongReply);
        }
        for (const k of correctKws) {
          if (!existing.correctKeywords.includes(k)) existing.correctKeywords.push(k);
        }
        for (const k of wrongKws) {
          if (!existing.wrongKeywords.includes(k)) existing.wrongKeywords.push(k);
        }
        if (existing.views === null && views !== null) {
          existing.views = views;
        }
      }
    }
  }

  // Ensure every imported reel has fallback templates if none provided
  const reels: ReelRecord[] = Array.from(groupedReels.values()).map((r) => ({
    ...r,
    correctReplies: r.correctReplies.length > 0 ? r.correctReplies : buildCorrectTemplates(r.correctOption),
    wrongReplies: r.wrongReplies.length > 0 ? r.wrongReplies : buildWrongTemplates(r.correctOption),
  }));

  const comments: ProcessedCommentRecord[] = [];
  if (logSheetName && workbook.Sheets[logSheetName]) {
    const logRows = readSheetRows(workbook.Sheets[logSheetName]);
    const headerIdx = findHeaderRowIndex(logRows, isCommentsHeaderRow);
    const startIdx = headerIdx !== -1 ? headerIdx + 1 : 1;
    const cols = buildColumnMap(
      headerIdx !== -1 ? logRows[headerIdx] : null,
      {
        commentId: ["comment id", "id comment", "id"],
        mediaId: ["media id", "reel id", "id media"],
        userName: ["user name", "username", "author", "nom"],
        userComment: ["user comment", "comment", "message", "commentaire"],
        verdict: ["verdict", "status", "statut"],
        timestamp: ["timestamp", "date", "created at"],
      },
      {
        commentId: 0,
        mediaId: 1,
        userName: 2,
        userComment: 3,
        verdict: 4,
        timestamp: 5,
      },
    );

    for (let i = startIdx; i < logRows.length; i++) {
      const row = logRows[i];
      if (!Array.isArray(row)) continue;
      const commentId = readCellIdFromSheet(
        workbook.Sheets[logSheetName],
        i,
        cols.commentId,
        row[cols.commentId],
      );
      const mediaId = readCellIdFromSheet(
        workbook.Sheets[logSheetName],
        i,
        cols.mediaId,
        row[cols.mediaId],
      );
      if (!commentId || !mediaId) continue;
      comments.push({
        commentId,
        mediaId,
        userName: String(row[cols.userName] ?? "Follower").trim() || "Follower",
        userComment: String(row[cols.userComment] ?? "").trim(),
        verdict: normalizeVerdict(row[cols.verdict]),
        timestamp: formatTimestamp(row[cols.timestamp], nowIso),
      });
    }
  }

  return {
    reelsImported: reels.length,
    reelsUpdated: 0,
    commentsImported: comments.length,
    sheetsFound,
    reels,
    comments,
  };
}

export function buildExcelWorkbookBuffer(
  reels: ReelRecord[],
  comments: ProcessedCommentRecord[],
  onlyFirstRowPerMedia: boolean,
): Buffer {
  const wb = XLSX.utils.book_new();

  // Sheet 1: Feuille 1 (exact Excel column contract A..I)
  const mainAoA: Array<Array<string | number>> = [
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
  ];

  for (const reel of reels) {
    const rowCount = Math.max(reel.correctReplies.length, reel.wrongReplies.length, 1);
    const count = Math.min(rowCount, 10);
    const correctKwStr = reel.correctKeywords.join(", ");
    const wrongKwStr = reel.wrongKeywords.join(", ");

    for (let k = 0; k < count; k++) {
      const showViews = onlyFirstRowPerMedia ? k === 0 : true;
      mainAoA.push([
        sanitizeSpreadsheetCell(reel.mediaId),
        sanitizeSpreadsheetCell(reel.title),
        reel.correctOption,
        sanitizeSpreadsheetCell(reel.correctReplies[k] || ""),
        sanitizeSpreadsheetCell(reel.wrongReplies[k] || ""),
        sanitizeSpreadsheetCell(correctKwStr),
        sanitizeSpreadsheetCell(wrongKwStr),
        reel.active ? "YES" : "NO",
        showViews && typeof reel.views === "number" && Number.isFinite(reel.views) ? reel.views : "",
      ]);
    }
  }

  const mainSheet = XLSX.utils.aoa_to_sheet(mainAoA);
  // Force text format (@) on Column A (Media ID) so Excel never converts 18-digit IDs to scientific notation
  for (let r = 1; r < mainAoA.length; r++) {
    const addr = XLSX.utils.encode_cell({ r, c: 0 });
    if (mainSheet[addr]) {
      mainSheet[addr].t = "s";
      mainSheet[addr].v = String(mainAoA[r][0] ?? "");
      mainSheet[addr].z = "@";
    }
  }
  mainSheet["!cols"] = [
    { wch: 30 },
    { wch: 48 },
    { wch: 14 },
    { wch: 44 },
    { wch: 44 },
    { wch: 32 },
    { wch: 32 },
    { wch: 18 },
    { wch: 12 },
  ];
  XLSX.utils.book_append_sheet(wb, mainSheet, "Feuille 1");

  // Sheet 2: Processed_Comments (exact Excel column contract A..F)
  const logAoA: Array<Array<string | number>> = [
    [
      "Comment ID",
      "Media ID",
      "User Name",
      "User Comment",
      "Verdict (PENDING, IGNORE, WRONG (AI), CORRECT (AI), WRONG (SHEET), CORRECT (SHEET))",
      "Timestamp",
    ],
  ];

  for (const c of comments) {
    const exportVerdict = c.verdict === "IGNORED" ? "IGNORE" : c.verdict;
    logAoA.push([
      sanitizeSpreadsheetCell(c.commentId),
      sanitizeSpreadsheetCell(c.mediaId),
      sanitizeSpreadsheetCell(c.userName),
      sanitizeSpreadsheetCell(c.userComment),
      sanitizeSpreadsheetCell(exportVerdict),
      sanitizeSpreadsheetCell(c.timestamp),
    ]);
  }

  const logSheet = XLSX.utils.aoa_to_sheet(logAoA);
  // Force text format (@) on Column A (Comment ID) and Column B (Media ID)
  for (let r = 1; r < logAoA.length; r++) {
    for (const cIdx of [0, 1]) {
      const addr = XLSX.utils.encode_cell({ r, c: cIdx });
      if (logSheet[addr]) {
        logSheet[addr].t = "s";
        logSheet[addr].v = String(logAoA[r][cIdx] ?? "");
        logSheet[addr].z = "@";
      }
    }
  }
  logSheet["!cols"] = [
    { wch: 24 },
    { wch: 28 },
    { wch: 22 },
    { wch: 46 },
    { wch: 28 },
    { wch: 26 },
  ];
  XLSX.utils.book_append_sheet(wb, logSheet, "Processed_Comments");

  const rawOut = XLSX.write(wb, {
    type: "buffer",
    bookType: "xlsx",
    compression: true,
    bookSST: true,
  });
  return Buffer.isBuffer(rawOut) ? rawOut : Buffer.from(rawOut);
}
