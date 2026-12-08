import { useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { ChatMessage } from "./backend";
import { applyReaction } from "./chatUtils";
import type { ChannelList } from "./chatChannelPatch";
import { isoMicros, mapMessages, upsertLive, type History } from "./chatHistory";

// Query-cache access for chat messages. Every writer goes through here so the cached shapes
// (History for a channel, { replies } for a thread) stay consistent.
export const chatHistoryKey = (channelId: string) => ["chat-history", channelId] as const;
export const chatChannelsKey = ["chat-channels"] as const;
export const chatThreadKey = (parentId: string) => ["chat-thread", parentId] as const;

type ThreadData = { replies: ChatMessage[] };

export function patchChatHistory(qc: QueryClient, channelId: string, fn: (h: History) => History): void {
  qc.setQueryData<History>(chatHistoryKey(channelId), (old) => (old ? fn(old) : old));
}

// Applies `fn` to the message with this id wherever it is cached: the channel list and any thread.
export function patchChatMessage(qc: QueryClient, channelId: string, id: string, fn: (m: ChatMessage) => ChatMessage): void {
  const one = (m: ChatMessage) => (m.id === id ? fn(m) : m);
  patchChatHistory(qc, channelId, (h) => mapMessages(h, one));
  qc.setQueriesData<ThreadData>({ queryKey: ["chat-thread"] }, (old) => (old ? { ...old, replies: old.replies.map(one) } : old));
}

// Swaps a temporary (optimistic) row for the server's message. When the server's message is
// already there (the socket echo won the race) the temporary row is only removed: no duplicate.
export function replaceTemp(list: ChatMessage[], tempId: string, server: ChatMessage): ChatMessage[] {
  const rest = list.filter((m) => m.id !== tempId);
  if (rest.some((m) => m.id === server.id)) return rest;
  return [...rest, server].sort((a, b) => isoMicros(a.created_at) - isoMicros(b.created_at));
}

// Inserts an optimistic (pending) row: into the channel history, or into its open thread.
export function insertPendingMessage(qc: QueryClient, msg: ChatMessage): void {
  if (!msg.parent_id) { patchChatHistory(qc, msg.channel_id, (h) => upsertLive(h, msg)); return; }
  qc.setQueryData<ThreadData>(chatThreadKey(msg.parent_id), (old) => (old ? { ...old, replies: [...old.replies, msg] } : old));
}

// Replaces a pending row with the server's message (see replaceTemp).
export function replacePendingMessage(qc: QueryClient, channelId: string, parentId: string, tempId: string, server: ChatMessage): void {
  if (!parentId) {
    patchChatHistory(qc, channelId, (h) => (h.messages.some((m) => m.id === tempId)
      ? { ...h, messages: replaceTemp(h.messages, tempId, server) }
      : upsertLive(h, server)));
    return;
  }
  qc.setQueryData<ThreadData>(chatThreadKey(parentId), (old) => (old ? { ...old, replies: replaceTemp(old.replies, tempId, server) } : old));
}

export function removeChatMessage(qc: QueryClient, channelId: string, parentId: string, id: string): void {
  if (!parentId) {
    patchChatHistory(qc, channelId, (h) => (h.messages.some((m) => m.id === id) ? { ...h, messages: h.messages.filter((m) => m.id !== id) } : h));
    return;
  }
  qc.setQueryData<ThreadData>(chatThreadKey(parentId), (old) => (old ? { ...old, replies: old.replies.filter((m) => m.id !== id) } : old));
}

// Patches the cached conversation list. Returns false when `fn` cannot apply the change (the list
// has to be refetched); a list that is not cached yet needs nothing.
export function patchChannelList(qc: QueryClient, fn: (d: ChannelList) => ChannelList | null): boolean {
  const old = qc.getQueryData<ChannelList>(chatChannelsKey);
  if (!old) return true;
  const next = fn(old);
  if (!next) return false;
  if (next !== old) qc.setQueryData<ChannelList>(chatChannelsKey, next);
  return true;
}

export interface ChatSocketPayloadEvent { type: string; channel_id: string; payload: Record<string, unknown> }

// Applies a socket event to the caches incrementally instead of refetching the channel.
export function applyChatEvent(qc: QueryClient, ev: ChatSocketPayloadEvent, myId: string): void {
  const p = ev.payload;
  if (ev.type === "message") {
    const msg = p as unknown as ChatMessage;
    if (!msg?.id) return;
    if (!msg.parent_id) { patchChatHistory(qc, ev.channel_id, (h) => upsertLive(h, { ...msg, channel_id: msg.channel_id || ev.channel_id })); return; }
    patchChatHistory(qc, ev.channel_id, (h) => mapMessages(h, (m) => (m.id === msg.parent_id ? { ...m, reply_count: m.reply_count + 1 } : m)));
    qc.setQueryData<ThreadData>(chatThreadKey(msg.parent_id), (old) =>
      old && !old.replies.some((r) => r.id === msg.id) ? { ...old, replies: [...old.replies, msg] } : old);
  } else if (ev.type === "message_edit") {
    patchChatMessage(qc, ev.channel_id, String(p.id ?? ""), (m) => ({ ...m, body: String(p.body ?? ""), edited_at: String(p.edited_at ?? "") }));
  } else if (ev.type === "message_delete") {
    patchChatMessage(qc, ev.channel_id, String(p.id ?? ""), (m) => ({ ...m, deleted: true, body: "" }));
  } else if (ev.type === "reaction") {
    const strs = (v: unknown) => (Array.isArray(v) ? v.map(String) : undefined);
    patchChatMessage(qc, ev.channel_id, String(p.message_id ?? ""), (m) => applyReaction(m, {
      emoji: String(p.emoji ?? ""), userId: String(p.user_id ?? ""), userName: String(p.user_name ?? ""),
      remove: Boolean(p.remove), users: strs(p.users), userNames: strs(p.user_names),
    }, myId));
  }
}

// Subscribes to a channel's cached history without owning the query (the channel pane fetches it).
export function useCachedHistory(qc: QueryClient, channelId: string): History | undefined {
  return useSyncExternalStore(
    (cb) => qc.getQueryCache().subscribe(cb),
    () => qc.getQueryData<History>(chatHistoryKey(channelId)),
  );
}
