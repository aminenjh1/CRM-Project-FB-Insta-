import { useState, useRef, type FormEvent } from "react";
import { Upload, FileSpreadsheet, Download, X } from "lucide-react";
import { api } from "../utils/api";

interface ImportExcelModalProps {
  open: boolean;
  onClose: () => void;
  onImported: (message: string) => void;
}

export function ImportExcelModal({ open, onClose, onImported }: ImportExcelModalProps) {
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<"merge" | "replace">("merge");
  const [uploading, setUploading] = useState(false);
  const [downloadingTemplate, setDownloadingTemplate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) {
      setError("Please select an Excel (.xlsx, .xls), CSV, or TSV file first.");
      return;
    }
    setError(null);
    setUploading(true);
    try {
      const result = await api.importExcel(file, mode);
      setFile(null);
      onImported(
        `Imported ${result.addedReels} added, ${result.updatedReels} updated Reel(s) and ${result.addedComments} comment log(s) from ${result.sheetsFound.join(", ")}.`,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed.");
    } finally {
      setUploading(false);
    }
  };

  const handleDownloadTemplate = async () => {
    setError(null);
    setDownloadingTemplate(true);
    try {
      await api.downloadExcel("/api/excel/template", "QuizLab_Defi_Template.xlsx");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to download template.");
    } finally {
      setDownloadingTemplate(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-excel-title"
    >
      <div className="w-full max-w-lg rounded-lg border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <FileSpreadsheet className="h-5 w-5 text-[#1D4ED8]" aria-hidden="true" />
            <h2 id="import-excel-title" className="text-base font-semibold text-slate-900">
              Import Excel Workbook
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
            aria-label="Close import modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5 p-6">
          <div className="space-y-2 text-xs leading-relaxed text-slate-600">
            <p>
              Matches your exact workbook structure with{" "}
              <span className="font-mono text-slate-900">Feuille 1</span> and{" "}
              <span className="font-mono text-slate-900">Processed_Comments</span>:
            </p>
            <ul className="space-y-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[11px] text-slate-700">
              <li>
                Feuille 1: Media ID, Reel Title, Correct Option, Correct Reply, Wrong Reply, Correct
                Keywords, Wrong Keywords, Active (YES or NO), Views
              </li>
              <li>
                Processed_Comments: Comment ID, Media ID, User Name, User Comment, Verdict
                (PENDING, IGNORE, WRONG/CORRECT AI or SHEET), Timestamp
              </li>
            </ul>
            <p className="text-slate-500">
              Rows using <span className="font-mono text-slate-700">AUTO_SYNC_REEL_ID_*</span> are
              kept intact as scheduled posts and matched by Facebook post description/question once
              published, replacing only the placeholder ID with the live Media ID.
            </p>
          </div>

          <div>
            <label
              htmlFor="excel-file-input"
              className="flex cursor-pointer flex-col items-center justify-center rounded-md border border-dashed border-slate-300 bg-slate-50 px-6 py-8 text-center transition-colors hover:border-[#1D4ED8] hover:bg-blue-50/30"
            >
              <Upload className="mb-2 h-6 w-6 text-slate-400" aria-hidden="true" />
              {file ? (
                <div>
                  <p className="text-sm font-medium text-slate-900">{file.name}</p>
                  <p className="mt-1 font-mono text-xs text-slate-500 tabular-nums">
                    {(file.size / 1024).toFixed(1)} KB
                  </p>
                </div>
              ) : (
                <div>
                  <p className="text-sm font-medium text-slate-800">
                    Choose an .xlsx, .xls, .csv, or .tsv file
                  </p>
                  <p className="mt-1 text-xs text-slate-500">Maximum size 15 MB</p>
                </div>
              )}
              <input
                ref={inputRef}
                id="excel-file-input"
                type="file"
                accept=".xlsx,.xls,.csv,.tsv"
                className="sr-only"
                onChange={(e) => {
                  const chosen = e.target.files?.[0] || null;
                  setFile(chosen);
                  setError(null);
                }}
              />
            </label>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold text-slate-700">Import mode</legend>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setMode("merge")}
                className={`rounded-md border px-3 py-2.5 text-left text-sm transition-colors ${
                  mode === "merge"
                    ? "border-[#1D4ED8] bg-blue-50/60 text-slate-900"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
              >
                <div className="font-medium">Merge catalog</div>
                <div className="mt-0.5 text-xs text-slate-500">Keep existing & update matches</div>
              </button>
              <button
                type="button"
                onClick={() => setMode("replace")}
                className={`rounded-md border px-3 py-2.5 text-left text-sm transition-colors ${
                  mode === "replace"
                    ? "border-[#1D4ED8] bg-blue-50/60 text-slate-900"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
              >
                <div className="font-medium">Replace catalog</div>
                <div className="mt-0.5 text-xs text-slate-500">Use uploaded file exclusively</div>
              </button>
            </div>
          </fieldset>

          {error && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
              {error}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={handleDownloadTemplate}
              disabled={downloadingTemplate}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 transition-colors hover:text-[#1D4ED8] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              {downloadingTemplate ? "Downloading..." : "Download sample template"}
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={uploading}
                className="rounded-md bg-[#1D4ED8] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#1E40AF] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {uploading ? "Importing..." : "Import File"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
