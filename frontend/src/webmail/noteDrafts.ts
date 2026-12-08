import type { NoteInput } from "./notesApi";

// Unsaved edits of a note kept on this device. A note's editor writes one when it closes or the page
// is hidden with an edit the server does not have yet (a save that failed, or one held back by a
// conflict), and removes it once a save goes through. Opening the note again offers it back.
// sessionStorage: the draft survives a reload or leaving the note, not the end of the session.

export interface NoteDraft {
  input: NoteInput;
  base?: string; // updated_at of the copy the draft was edited on
}

const PREFIX = "note.draft:";

const storage = (): Storage | null => { try { return globalThis.sessionStorage ?? null; } catch { return null; } };

export function readNoteDraft(noteId: string): NoteDraft | null {
  try {
    const raw = storage()?.getItem(PREFIX + noteId);
    if (!raw) return null;
    const d = JSON.parse(raw) as Partial<NoteDraft>;
    if (!d.input || typeof d.input.title !== "string") return null;
    return { input: d.input, base: typeof d.base === "string" ? d.base : undefined };
  } catch {
    return null;
  }
}

export function writeNoteDraft(noteId: string, d: NoteDraft) {
  try { storage()?.setItem(PREFIX + noteId, JSON.stringify(d)); } catch { /* quota or private mode */ }
}

export function clearNoteDraft(noteId: string) {
  try { storage()?.removeItem(PREFIX + noteId); } catch { /* storage unavailable */ }
}
