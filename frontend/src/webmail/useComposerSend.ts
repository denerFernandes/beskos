import { useQuery, useQueryClient } from "@tanstack/react-query";
import { backend, type ChatAttachment, type ChatMember, type ChatMessage } from "./backend";
import { applySlash } from "./chatUtils";
import { chatHistoryKey, chatThreadKey } from "./chatCache";
import type { History } from "./chatHistory";
import { isTempId, sendMessage, type OutgoingMessage } from "./chatOutbox";
import { emitEditRequest } from "./chatEditBus";

// What the composer hands to the server: the same preparation (slash commands, mentions kept only
// when their name is still in the text) for an immediate and a scheduled send.
export function buildOutgoing(channelId: string, parentId: string, text: string, atts: ChatAttachment[], members: ChatMember[], picked: Set<string>): OutgoingMessage | null {
  const body = applySlash(text.trim());
  if (!body && atts.length === 0) return null;
  const mentions = members.filter((m) => picked.has(m.user_id) && body.includes("@" + (m.name || m.email))).map((m) => m.user_id);
  return { channelId, parentId, body, mentions, attachments: atts };
}

// The latest message the user wrote and can still edit, among those loaded.
export function lastEditable(list: ChatMessage[], me: { id?: string; email?: string }): ChatMessage | undefined {
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m.deleted || m.bot_name || isTempId(m.id) || m.pending || m.failed) continue;
    if ((me.id && m.user_id === me.id) || (!me.id && me.email && m.author_email === me.email)) return m;
  }
  return undefined;
}

export function useComposerSend(channelId: string, parentId: string) {
  const qc = useQueryClient();
  const meQ = useQuery({ queryKey: ["me"], queryFn: () => backend.me(), retry: false, staleTime: Infinity });
  const me = { id: meQ.data?.id ?? "", name: meQ.data?.name ?? "", email: meQ.data?.email ?? "" };

  const send = (out: OutgoingMessage) => sendMessage(qc, out, me);

  const schedule = (out: OutgoingMessage, at: Date) => backend.chatSchedule(out.channelId, out.body, at.toISOString(), {
    parent_id: out.parentId || undefined, attachments: out.attachments, mentions: out.mentions,
  });

  // ArrowUp in an empty composer: asks the row of the user's last message to open its editor.
  const editLast = (): boolean => {
    const list = parentId
      ? qc.getQueryData<{ replies: ChatMessage[] }>(chatThreadKey(parentId))?.replies
      : qc.getQueryData<History>(chatHistoryKey(channelId))?.messages;
    const m = lastEditable(list ?? [], me);
    if (!m) return false;
    emitEditRequest(m.id);
    return true;
  };

  return { send, schedule, editLast };
}
