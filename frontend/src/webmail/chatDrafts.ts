import type { ChatAttachment } from "./backend";

// Per-conversation drafts. The composer unmounts when the conversation changes or another tab is
// shown, so the typed text and the uploaded-but-unsent attachments live here. The text also goes
// to sessionStorage so a reload keeps it; attachments only survive while the page does.

export interface Draft { text: string; atts: ChatAttachment[] }

const PREFIX = "chat.draft:";
const store = new Map<string, Draft>();

const storage = (): Storage | null => { try { return globalThis.sessionStorage ?? null; } catch { return null; } };

export const draftKey = (channelId: string, parentId = "") => `${channelId}:${parentId}`;

export function getDraft(key: string): Draft {
  let d = store.get(key);
  if (!d) {
    let text = "";
    try { text = storage()?.getItem(PREFIX + key) ?? ""; } catch { /* storage unavailable */ }
    d = { text, atts: [] };
    store.set(key, d);
  }
  return d;
}

export function setDraftText(key: string, text: string) {
  getDraft(key).text = text;
  try {
    if (text) storage()?.setItem(PREFIX + key, text); else storage()?.removeItem(PREFIX + key);
  } catch { /* quota or private mode */ }
}

export function setDraftAtts(key: string, atts: ChatAttachment[]) { getDraft(key).atts = atts; }

export function addDraftAtt(key: string, att: ChatAttachment) { const d = getDraft(key); d.atts = [...d.atts, att]; }

export function clearDraft(key: string) { setDraftText(key, ""); setDraftAtts(key, []); }

// Text put back into a draft from outside the composer (a failed message that was discarded).
// An open composer for that key listens and shows it; otherwise it is read on the next mount.
const restoreListeners = new Set<(key: string) => void>();

export function restoreDraft(key: string, text: string, atts: ChatAttachment[]) {
  const d = getDraft(key);
  setDraftText(key, d.text.trim() ? `${d.text}\n${text}` : text);
  setDraftAtts(key, [...d.atts, ...atts.filter((a) => !d.atts.some((x) => x.file_id === a.file_id))]);
  restoreListeners.forEach((fn) => fn(key));
}

export function onDraftRestore(fn: (key: string) => void): () => void {
  restoreListeners.add(fn);
  return () => { restoreListeners.delete(fn); };
}
