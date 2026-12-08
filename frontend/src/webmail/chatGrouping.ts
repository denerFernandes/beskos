import type { ChatMessage } from "./backend";
import { parseCall } from "./chatUtils";

export const GROUP_WINDOW_MS = 5 * 60000;

// Identity of whoever the row is shown as. A webhook posts under the user who created it, so the
// user id alone cannot tell a person from their bot: the bot name is part of the key.
export function authorKey(m: Pick<ChatMessage, "user_id" | "bot_name">): string {
  return m.bot_name ? `bot:${m.user_id}:${m.bot_name}` : `user:${m.user_id}`;
}

export function isCallMessage(m: Pick<ChatMessage, "body" | "deleted">): boolean {
  return !m.deleted && parseCall(m.body) !== null;
}

// A row drops its header when it continues the previous row of the same author within the window.
// A call card always breaks the group, on either side.
export function isGrouped(m: ChatMessage, prev?: ChatMessage): boolean {
  if (!prev || isCallMessage(m) || isCallMessage(prev)) return false;
  if (authorKey(prev) !== authorKey(m)) return false;
  return new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() < GROUP_WINDOW_MS;
}

// Only the human author edits, and never a bot row (it is stored under the webhook creator).
export function canEditRow(m: Pick<ChatMessage, "bot_name">, mine: boolean): boolean {
  return mine && !m.bot_name;
}
