import { useQuery, useQueryClient } from "@tanstack/react-query";
import { backend, type ChatMessage } from "./backend";
import { applyReaction } from "./chatUtils";
import { patchChatMessage } from "./chatCache";

// Message actions for a chat list. Each returns the request's promise (the row awaits it and shows
// the failure) and patches the cache from the REST response, so the result does not depend on the
// socket echo. The echo is idempotent and becomes a no-op.
export function useMessageActions(channelId: string) {
  const qc = useQueryClient();
  const meQ = useQuery({ queryKey: ["me"], queryFn: () => backend.me(), retry: false, staleTime: Infinity });
  const myId = meQ.data?.id ?? "";
  const patch = (id: string, fn: (m: ChatMessage) => ChatMessage) => patchChatMessage(qc, channelId, id, fn);

  const react = async (mid: string, emoji: string, mine: boolean) => {
    await backend.chatReact(mid, emoji, mine);
    const userName = meQ.data?.name || meQ.data?.email || "";
    if (myId) patch(mid, (m) => applyReaction(m, { emoji, userId: myId, userName, remove: mine }, myId));
  };

  const edit = (m: ChatMessage) => async (body: string) => {
    const r = await backend.chatEdit(m.id, body);
    patch(m.id, (x) => ({ ...x, body: r.body ?? body, edited_at: r.edited_at ?? new Date().toISOString() }));
  };

  const remove = (m: ChatMessage) => async () => {
    await backend.chatDelete(m.id);
    patch(m.id, (x) => ({ ...x, deleted: true, body: "" }));
  };

  const toggleSave = (m: ChatMessage) => async () => {
    if (m.saved) await backend.chatUnsave(m.id);
    else await backend.chatSave(m.id);
    patch(m.id, (x) => ({ ...x, saved: !m.saved }));
    void qc.invalidateQueries({ queryKey: ["chat-saved"] });
  };

  return { react, edit, remove, toggleSave };
}
