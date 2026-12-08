import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ChatMessage } from "./backend";
import { appendNewer, fromLatest, fromWindow, mergeLatest, prependOlder, type History } from "./chatHistory";
import { historyApi } from "./chatHistoryApi";
import { chatHistoryKey } from "./chatCache";

export interface JumpResult { found: boolean; parentId?: string }

// Loaded history of one channel (see chatHistory.ts for the merge rules). A refetch (send, window
// focus, invalidation) merges the latest page into the loaded slice, so older pages never drop out
// and no gap opens. A detached window (jump to a message) is left untouched by refetches.
export function useChatHistory(channelId: string, focusAtOpen: string | null) {
  const qc = useQueryClient();
  const key = chatHistoryKey(channelId);
  const get = () => qc.getQueryData<History>(key);
  const set = (fn: (h: History) => History) => qc.setQueryData<History>(key, (old) => (old ? fn(old) : old));
  const focusRef = useRef(focusAtOpen);

  // Returning to a conversation whose cached slice is a detached window starts again at the latest.
  useState(() => {
    if (get()?.detached && !focusAtOpen) qc.removeQueries({ queryKey: key, exact: true });
    return null;
  });

  const query = useQuery({
    queryKey: key,
    retry: false,
    queryFn: async (): Promise<History> => {
      const focus = focusRef.current;
      focusRef.current = null;
      if (!get() && focus) {
        try { return fromWindow(await historyApi.around(channelId, focus), focus); }
        catch { /* the message may be gone: open at the latest; the jump reports it */ }
      }
      if (get()?.detached) return get()!;
      const page = await historyApi.latest(channelId);
      const now = get(); // read after the request: a page loaded meanwhile is kept
      return now?.detached ? now : mergeLatest(now, page);
    },
  });

  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadingNewer, setLoadingNewer] = useState(false);

  const loadOlder = async () => {
    const h = get();
    if (loadingOlder || !h?.messages.length) return;
    setLoadingOlder(true);
    try {
      const page = await historyApi.before(channelId, h.messages[0].created_at);
      set((cur) => prependOlder(cur, page));
    } finally { setLoadingOlder(false); }
  };

  const jumpToLatest = async () => {
    const page = await historyApi.latest(channelId);
    qc.setQueryData<History>(key, fromLatest(page));
  };

  const loadNewer = async () => {
    const h = get();
    const last = h?.messages[h.messages.length - 1];
    if (loadingNewer || !last) return;
    setLoadingNewer(true);
    try {
      const page = await historyApi.after(channelId, last.id);
      // A backend without forward paging ignores ?after= and answers the latest page.
      if (typeof page.has_newer !== "boolean") qc.setQueryData<History>(key, fromLatest(page));
      else set((cur) => appendNewer(cur, page));
    } finally { setLoadingNewer(false); }
  };

  // Makes sure `target` (or, for a thread reply, its parent) is loaded. Throws when the request fails.
  const jumpTo = async (target: string): Promise<JumpResult> => {
    const h = get();
    if (h?.messages.some((m) => m.id === target)) return { found: true };
    if (h?.focus?.id === target && h.focus.parentId) return { found: true, parentId: h.focus.parentId };
    const page = await historyApi.around(channelId, target);
    const parentId = page.focus_parent_id || undefined;
    const pivot = parentId ?? target;
    const found = page.messages.some((m) => m.id === pivot);
    const keep = parentId && h?.messages.some((m) => m.id === parentId);
    if (found && !keep) qc.setQueryData<History>(key, fromWindow(page, target));
    return { found, parentId };
  };

  const find = (id: string): ChatMessage | undefined => get()?.messages.find((m) => m.id === id);

  return { query, history: query.data, loadOlder, loadNewer, jumpTo, jumpToLatest, find, loadingOlder, loadingNewer };
}
