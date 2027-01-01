import { useState, useEffect, type FormEvent } from "react";
import { X } from "lucide-react";
import type { CorrectLetter, ReelRecord } from "../shared/types";
import { api } from "../utils/api";

interface ReelModalProps {
  open: boolean;
  editingReel: ReelRecord | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}

export function ReelModal({ open, editingReel, onClose, onSaved }: ReelModalProps) {
  const [mediaId, setMediaId] = useState("");
  const [igMediaId, setIgMediaId] = useState("");
  const [title, setTitle] = useState("");
  const [correctOption, setCorrectOption] = useState<CorrectLetter>("B");
  const [correctKeywords, setCorrectKeywords] = useState("");
  const [wrongKeywords, setWrongKeywords] = useState("");
  const [correctRepliesText, setCorrectRepliesText] = useState("");
  const [wrongRepliesText, setWrongRepliesText] = useState("");
  const [active, setActive] = useState(true);
  const [views, setViews] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (editingReel) {
      setMediaId(editingReel.mediaId);
      setIgMediaId(editingReel.igMediaId || "");
      setTitle(editingReel.title);
      setCorrectOption(editingReel.correctOption);
      setCorrectKeywords(editingReel.correctKeywords.join(", "));
      setWrongKeywords(editingReel.wrongKeywords.join(", "));
      setCorrectRepliesText(editingReel.correctReplies.join("\n"));
      setWrongRepliesText(editingReel.wrongReplies.join("\n"));
      setActive(editingReel.active);
      setViews(editingReel.views !== null ? String(editingReel.views) : "");
    } else {
      setMediaId("");
      setIgMediaId("");
      setTitle("");
      setCorrectOption("B");
      setCorrectKeywords("");
      setWrongKeywords("");
      setCorrectRepliesText("");
      setWrongRepliesText("");
      setActive(true);
      setViews("");
    }
  }, [open, editingReel]);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!mediaId.trim() || !title.trim()) {
      setError("Media ID and Quiz Title are required.");
      return;
    }
    setSaving(true);
    setError(null);

    const payload = {
      mediaId: mediaId.trim(),
      igMediaId: igMediaId.trim(),
      title: title.trim(),
      correctOption,
      correctKeywords,
      wrongKeywords,
      correctReplies: correctRepliesText
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean),
      wrongReplies: wrongRepliesText
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean),
      active,
      views: views.trim() === "" ? null : Number(views),
    };

    try {
      if (editingReel) {
        await api.updateReel(editingReel.mediaId, payload);
        onSaved(`Updated Reel ${payload.mediaId}.`);
      } else {
        await api.createReel(payload);
        onSaved(`Added Reel ${payload.mediaId}.`);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save Reel.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reel-modal-title"
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-slate-200 bg-white">
        <div className="sticky top-0 flex items-center justify-between border-b border-slate-200 bg-white px-6 py-4">
          <h2 id="reel-modal-title" className="text-base font-semibold text-slate-900">
            {editingReel ? "Edit Reel" : "Add Reel"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
            aria-label="Close reel form"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label htmlFor="reel-media-id" className="block text-xs font-medium text-slate-700">
                Facebook Media ID
              </label>
              <input
                id="reel-media-id"
                type="text"
                value={mediaId}
                onChange={(e) => setMediaId(e.target.value)}
                placeholder="1402910556233593_122198841021 or AUTO_SYNC_REEL_ID_363"
                className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                required
              />
            </div>

            <div>
              <label htmlFor="reel-correct-option" className="block text-xs font-medium text-slate-700">
                Correct Option
              </label>
              <select
                id="reel-correct-option"
                value={correctOption}
                onChange={(e) => setCorrectOption(e.target.value as CorrectLetter)}
                className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
              >
                <option value="A">Option A</option>
                <option value="B">Option B</option>
                <option value="C">Option C</option>
                <option value="D">Option D</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="reel-ig-media-id" className="block text-xs font-medium text-slate-700">
              Instagram Media ID (optional — auto-matched by description during IG cycles)
            </label>
            <input
              id="reel-ig-media-id"
              type="text"
              value={igMediaId}
              onChange={(e) => setIgMediaId(e.target.value)}
              placeholder="Auto-linked on Instagram sync (e.g. 18054321098765432)"
              className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
          </div>

          <div>
            <label htmlFor="reel-title" className="block text-xs font-medium text-slate-700">
              Reel Title, Question & Options
            </label>
            <textarea
              id="reel-title"
              rows={2}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Sujet — Question : ... | A: ... | B: ... | C: ... | D: ..."
              className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
              required
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="reel-correct-kws" className="block text-xs font-medium text-slate-700">
                Correct Keywords (comma-separated)
              </label>
              <input
                id="reel-correct-kws"
                type="text"
                value={correctKeywords}
                onChange={(e) => setCorrectKeywords(e.target.value)}
                placeholder="paris, b, 2, deux"
                className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
              />
            </div>
            <div>
              <label htmlFor="reel-wrong-kws" className="block text-xs font-medium text-slate-700">
                Wrong Keywords (comma-separated)
              </label>
              <input
                id="reel-wrong-kws"
                type="text"
                value={wrongKeywords}
                onChange={(e) => setWrongKeywords(e.target.value)}
                placeholder="lyon, marseille, a, c, d"
                className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="reel-correct-replies" className="block text-xs font-medium text-slate-700">
                Correct Reply Templates (one per line, optional)
              </label>
              <textarea
                id="reel-correct-replies"
                rows={3}
                value={correctRepliesText}
                onChange={(e) => setCorrectRepliesText(e.target.value)}
                placeholder="Leave blank to generate 10 default French templates"
                className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
              />
            </div>
            <div>
              <label htmlFor="reel-wrong-replies" className="block text-xs font-medium text-slate-700">
                Wrong Reply Templates (one per line, optional)
              </label>
              <textarea
                id="reel-wrong-replies"
                rows={3}
                value={wrongRepliesText}
                onChange={(e) => setWrongRepliesText(e.target.value)}
                placeholder="Leave blank to generate 10 default French templates"
                className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 pt-4">
            <div className="flex items-center gap-6">
              <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={active}
                  onChange={(e) => setActive(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 accent-[#1D4ED8]"
                />
                Active for scanning
              </label>
              <div className="flex items-center gap-2">
                <label htmlFor="reel-views" className="text-xs font-medium text-slate-600">
                  Views
                </label>
                <input
                  id="reel-views"
                  type="number"
                  min={0}
                  value={views}
                  onChange={(e) => setViews(e.target.value)}
                  placeholder="—"
                  className="w-28 rounded-md border border-slate-300 px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-[#1D4ED8] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-md bg-[#1D4ED8] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#1E40AF] disabled:opacity-50"
              >
                {saving ? "Saving..." : editingReel ? "Save Changes" : "Add Reel"}
              </button>
            </div>
          </div>

          {error && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
              {error}
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
