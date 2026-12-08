import { publicUrl } from "../apiBase";

// Query parameter that carries the message a chat link points at: /mail/chat/<channel>?m=<message>.
export const CHAT_MESSAGE_PARAM = "m";

// In-app path of a message permalink (for router navigation).
export function chatMessagePath(channelId: string, messageId: string): string {
  return `/mail/chat/${encodeURIComponent(channelId)}?${CHAT_MESSAGE_PARAM}=${encodeURIComponent(messageId)}`;
}

// Shareable absolute link to a message. Opening it selects the conversation, loads the message in
// context and highlights it (a thread reply opens its thread).
export function chatMessageLink(channelId: string, messageId: string): string {
  return publicUrl(chatMessagePath(channelId, messageId));
}
