import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "./backend";
import { notesApi, type Note, type NoteInput, type SavedNote } from "./notesApi";

// Debounced autosave of one note, shared by the Notes app and the meeting panel.
//
// - Saves run one at a time; an edit made during a save is sent right after it, with the updated_at
//   that save returned.
// - Every save carries expected_updated_at. A 409 sets `conflict` and stops saving until the user
//   picks a version (keepMine / takeTheirs).
// - A pending edit is sent when the component unmounts, when the tab is hidden and on pagehide,
//   with keepalive so the request survives the page closing.

export type SaveStatus = "idle" | "pending" | "saving" | "unsaved";

const KEEPALIVE_LIMIT = 60_000; // browsers refuse keepalive bodies over 64 KB

export function useNoteAutosave(noteId: string | null, updatedAt: string | undefined, opts: {
  delay: number;
  enabled: boolean;
  onSaved?: (n: SavedNote) => void;
  onError?: (message: string) => void;
}) {
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [conflict, setConflict] = useState(false);
  const id = useRef(noteId);
  const base = useRef(updatedAt);
  const latest = useRef<NoteInput | null>(null);
  const dirty = useRef(false);
  const inflight = useRef(false);
  const again = useRef(false);
  const blocked = useRef(false); // mirrors `conflict` for code running outside render
  const timer = useRef<number | undefined>(undefined);
  const cb = useRef(opts);
  cb.current = opts;
  id.current = noteId;
  if (base.current === undefined) base.current = updatedAt;

  const save = useCallback(async (keepalive = false): Promise<void> => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    const nid = id.current;
    const input = latest.current;
    if (!nid || !input || !dirty.current || blocked.current || !cb.current.enabled) return;
    if (inflight.current) { again.current = true; return; }
    inflight.current = true;
    dirty.current = false;
    setStatus("saving");
    const body = { ...input, expected_updated_at: base.current };
    try {
      const small = JSON.stringify(body).length < KEEPALIVE_LIMIT;
      const n = await notesApi.update(nid, body, { keepalive: keepalive && small });
      base.current = n.updated_at;
      cb.current.onSaved?.(n);
      setStatus(dirty.current ? "pending" : "idle");
    } catch (e) {
      dirty.current = true;
      setStatus("unsaved");
      if (e instanceof ApiError && e.code === "notes.conflict") {
        blocked.current = true;
        setConflict(true);
      } else {
        cb.current.onError?.((e as Error).message);
      }
    } finally {
      inflight.current = false;
      if (again.current && !blocked.current) {
        again.current = false;
        void save(keepalive);
      }
    }
  }, []);

  // Records the newest content and arms the debounce.
  const queue = useCallback((input: NoteInput) => {
    latest.current = input;
    dirty.current = true;
    if (blocked.current) return;
    setStatus("pending");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { void save(); }, cb.current.delay);
  }, [save]);

  // True while there is anything local the server does not have yet.
  const busy = useCallback(() => dirty.current || inflight.current || timer.current !== undefined, []);

  // Adopts a server copy (a live update or a refetch) as the new base. Only call when !busy().
  const adopt = useCallback((serverUpdatedAt: string) => {
    if (base.current && Date.parse(serverUpdatedAt) < Date.parse(base.current)) return false;
    base.current = serverUpdatedAt;
    return true;
  }, []);

  // Drops pending edits, e.g. before the note is deleted.
  const discard = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    dirty.current = false;
    again.current = false;
  }, []);

  // Conflict resolution: overwrite the newer copy with what is on screen.
  const keepMine = useCallback(async () => {
    if (!id.current) return;
    try {
      const current = await notesApi.get(id.current);
      base.current = current.updated_at;
      blocked.current = false;
      setConflict(false);
      dirty.current = true;
      await save();
    } catch (e) {
      cb.current.onError?.((e as Error).message);
    }
  }, [save]);

  // Conflict resolution: drop the local edits and return the newer copy for the caller to show.
  const takeTheirs = useCallback(async (): Promise<Note | null> => {
    if (!id.current) return null;
    try {
      const current = await notesApi.get(id.current);
      discard();
      base.current = current.updated_at;
      blocked.current = false;
      setConflict(false);
      setStatus("idle");
      return current;
    } catch (e) {
      cb.current.onError?.((e as Error).message);
      return null;
    }
  }, [discard]);

  // Flush on hide, on pagehide and on unmount.
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === "hidden") void save(true); };
    const onPageHide = () => { void save(true); };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
      void save(true);
    };
  }, [save]);

  return { status, conflict, queue, flush: () => save(), busy, adopt, discard, keepMine, takeTheirs };
}
