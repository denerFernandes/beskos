import type { ChatChannel, ChatMessage } from "./backend";
import { isOwnMessage, mentionsMe } from "./chatChannelPatch";

// Whether a live chat message alerts the user (sound and desktop notification). Only direct
// messages and messages that mention the user alert; plain channel messages stay silent.

export interface AlertContext {
  myId: string;
  presence: string;          // "active" | "away" | "dnd"
  openChannelId: string | null;
  hidden: boolean;           // the document is hidden
}

export interface ChatAlert { kind: "dm" | "mention"; sound: boolean }

export function chatAlert(msg: ChatMessage, channel: ChatChannel | undefined, ctx: AlertContext): ChatAlert | null {
  if (!channel || !msg?.id || msg.deleted) return null;
  if (isOwnMessage(msg, ctx.myId) || channel.is_self) return null;
  if (channel.notif_pref === "none") return null;
  const dm = channel.kind === "dm";
  const mention = mentionsMe(msg, ctx.myId);
  if (!dm && !mention) return null;
  // The user is looking at that conversation already.
  if (!ctx.hidden && ctx.openChannelId === channel.id) return null;
  if (ctx.presence === "dnd") return null;
  return { kind: mention ? "mention" : "dm", sound: ctx.presence !== "away" };
}

// Notification body: the text, shortened, or the first attachment's name.
export function alertBody(msg: ChatMessage, max = 160): string {
  const text = (msg.body ?? "").replace(/\s+/g, " ").trim();
  if (text) return text.length > max ? text.slice(0, max - 1) + "…" : text;
  return msg.attachments?.[0]?.name ?? "";
}
