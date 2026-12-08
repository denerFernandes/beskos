import type { ChatChannel, ChatMessage } from "./backend";
import { mentionsUser } from "./mentionNames";

// Incremental update of the conversation list from a live message, so a new message does not
// refetch the list for every client. The server stays the source of truth on the next refetch.

export interface ChannelList { channels: ChatChannel[]; discover: ChatChannel[] }

export const mentionsMe = (msg: ChatMessage, myId: string): boolean => mentionsUser(msg, myId);

export const isOwnMessage = (msg: ChatMessage, myId: string) => !!myId && msg.user_id === myId && !msg.bot_name;

// Returns the patched list, or null when the message belongs to a conversation that is not
// listed (a conversation that was just created: the caller refetches the list).
// `readingId` is the conversation the user is looking at: its count does not go up.
export function applyMessageToChannels(data: ChannelList, msg: ChatMessage, myId: string, readingId: string | null): ChannelList | null {
  const idx = data.channels.findIndex((c) => c.id === msg.channel_id);
  if (idx < 0) return null;
  // As the server counts: activity and mentions include thread replies; unread counts top-level
  // messages only (replies live in the thread).
  const c = data.channels[idx];
  const prevAt = c.last_message_at ? Date.parse(c.last_message_at) || 0 : 0;
  const at = Date.parse(msg.created_at) || 0;
  const next: ChatChannel = { ...c, last_message_at: at > prevAt ? msg.created_at : c.last_message_at };
  if (!isOwnMessage(msg, myId) && readingId !== c.id) {
    if (!msg.parent_id) next.unread = (c.unread ?? 0) + 1;
    if (mentionsMe(msg, myId)) next.mention_count = (c.mention_count ?? 0) + 1;
  }
  const channels = [...data.channels];
  channels[idx] = next;
  return { ...data, channels };
}
