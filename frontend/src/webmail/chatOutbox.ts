import type { QueryClient } from "@tanstack/react-query";
import { backend, type ChatAttachment, type ChatMessage } from "./backend";
import { insertPendingMessage, removeChatMessage, replacePendingMessage, patchChatMessage } from "./chatCache";
import { draftKey, restoreDraft } from "./chatDrafts";
import { toast } from "./toast";

// Optimistic send. A message appears at once as a pending row (temporary id), is replaced by the
// server's message when the request returns (or when the socket echo arrives first, whichever
// comes first), and on failure stays as a failed row with retry/discard.

export interface OutgoingMessage { channelId: string; parentId: string; body: string; mentions: string[]; attachments: ChatAttachment[] }
export interface Sender { id: string; name: string; email: string }

interface Entry extends OutgoingMessage { tempId: string; userId: string; serverId?: string }

const entries = new Map<string, Entry>();
let seq = 0;

export const isTempId = (id: string) => id.startsWith("tmp-");

export function pendingMessage(out: OutgoingMessage, me: Sender, tempId: string, now: Date): ChatMessage {
  return {
    id: tempId, channel_id: out.channelId, user_id: me.id, parent_id: out.parentId, body: out.body,
    author: me.name || me.email, author_email: me.email, deleted: false, edited_at: "",
    created_at: now.toISOString(), reply_count: 0, reactions: [], attachments: out.attachments,
    mentions: out.mentions, pending: true,
  };
}

// The temporary row a socket message of mine corresponds to (same conversation, thread and text).
export function matchPending(list: Iterable<Entry>, msg: ChatMessage): string | null {
  for (const e of list) {
    if (e.serverId || e.userId !== msg.user_id) continue;
    if (e.channelId === msg.channel_id && e.parentId === (msg.parent_id || "") && e.body === msg.body) return e.tempId;
  }
  return null;
}

async function deliver(qc: QueryClient, e: Entry): Promise<boolean> {
  try {
    const server = await backend.chatSend(e.channelId, e.body, e.parentId, e.mentions, e.attachments);
    if (server?.id) {
      e.serverId = server.id;
      replacePendingMessage(qc, e.channelId, e.parentId, e.tempId, { ...server, channel_id: server.channel_id || e.channelId });
    } else {
      removeChatMessage(qc, e.channelId, e.parentId, e.tempId);
    }
    entries.delete(e.tempId);
    return true;
  } catch (err) {
    patchChatMessage(qc, e.channelId, e.tempId, (m) => ({ ...m, pending: false, failed: true }));
    toast((err as Error).message);
    return false;
  }
}

// Sends a message optimistically. Resolves to true once the server accepted it.
export function sendMessage(qc: QueryClient, out: OutgoingMessage, me: Sender): Promise<boolean> {
  const tempId = `tmp-${Date.now().toString(36)}-${++seq}`;
  const e: Entry = { ...out, tempId, userId: me.id };
  entries.set(tempId, e);
  insertPendingMessage(qc, pendingMessage(out, me, tempId, new Date()));
  return deliver(qc, e);
}

// A socket "message" of mine: replaces the matching pending row before the cache applies the event.
export function reconcileEcho(qc: QueryClient, msg: ChatMessage, myId: string): void {
  if (!myId || msg.user_id !== myId || msg.bot_name) return;
  const tempId = matchPending(entries.values(), msg);
  if (!tempId) return;
  const e = entries.get(tempId)!;
  e.serverId = msg.id;
  replacePendingMessage(qc, e.channelId, e.parentId, tempId, msg);
}

export function retrySend(qc: QueryClient, tempId: string): void {
  const e = entries.get(tempId);
  if (!e) return;
  patchChatMessage(qc, e.channelId, tempId, (m) => ({ ...m, pending: true, failed: false }));
  void deliver(qc, e);
}

// Drops a failed row and puts its text and attachments back into that conversation's composer.
export function discardSend(qc: QueryClient, tempId: string): void {
  const e = entries.get(tempId);
  entries.delete(tempId);
  if (!e) return;
  removeChatMessage(qc, e.channelId, e.parentId, tempId);
  restoreDraft(draftKey(e.channelId, e.parentId), e.body, e.attachments);
}
