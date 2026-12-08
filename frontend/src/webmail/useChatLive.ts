import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { ChatChannel, ChatMessage } from "./backend";
import { applyChatEvent, chatChannelsKey, patchChannelList, patchChatMessage } from "./chatCache";
import { applyMessageToChannels } from "./chatChannelPatch";
import { alertBody, chatAlert } from "./chatAlerts";
import { openChatChannel } from "./chatFocus";
import { chatMessagePath } from "./chatLink";
import { reconcileEcho } from "./chatOutbox";
import { showDesktopNotification } from "./desktopNotify";
import { playSound } from "./sounds";
import { useChatSocket, useChatSocketReconnect, type ChatSocketEvent } from "./useChatSocket";

// Event types that change the SHAPE of the conversation list (a conversation appears, goes away,
// is renamed or archived, or its membership changes). Only these refetch the list; messages patch
// it in place. Other socket events the chat ignores here: "typing" (ChatView), "notes", "board"
// and "wiki_page" (other features sharing the socket).
const LIST_EVENTS = new Set(["members", "channel", "channel_delete"]);

function invalidateAfterDrop(qc: QueryClient) {
  for (const key of ["chat-history", "chat-channels", "chat-thread", "chat-pins", "chat-members", "chat-archived"]) {
    void qc.invalidateQueries({ queryKey: [key] });
  }
}

// App-wide chat realtime: keeps the chat caches current from the shared socket (also while the
// chat view is closed, which is what the rail badge and the window title read), resynchronizes
// after a dropped connection, and alerts on direct messages and mentions.
export function useChatLive({ myId, presence, channels }: { myId: string; presence: string; channels: ChatChannel[] | undefined }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const ctx = useRef({ myId, presence, channels });
  ctx.current = { myId, presence, channels };

  useChatSocketReconnect(() => invalidateAfterDrop(qc));

  const onMessage = (ev: ChatSocketEvent) => {
    const msg = { ...(ev.payload as unknown as ChatMessage) };
    if (!msg?.id) return;
    msg.channel_id = msg.channel_id || ev.channel_id;
    const { myId: me, presence: pres, channels: list } = ctx.current;
    reconcileEcho(qc, msg, me);
    const hidden = typeof document !== "undefined" && document.hidden;
    const open = openChatChannel();
    const reading = hidden ? null : open;
    if (!patchChannelList(qc, (d) => applyMessageToChannels(d, msg, me, reading))) {
      void qc.invalidateQueries({ queryKey: chatChannelsKey });
    }
    applyChatEvent(qc, ev, me);
    const channel = list?.find((c) => c.id === msg.channel_id);
    const alert = chatAlert(msg, channel, { myId: me, presence: pres, openChannelId: open, hidden });
    if (!alert || !channel) return;
    const sender = msg.bot_name || msg.author;
    const title = alert.kind === "dm" ? sender : t("chat.live.notifMention", { name: sender, channel: channel.is_general ? t("chat.generalName") : channel.name });
    showDesktopNotification("chat", { title, body: alertBody(msg), tag: `chat:${channel.id}`, link: chatMessagePath(channel.id, msg.id) });
    if (alert.sound) playSound("notify");
  };

  useChatSocket((ev) => {
    if (ev.type === "message") { onMessage(ev); return; }
    if (ev.type === "pins") {
      void qc.invalidateQueries({ queryKey: ["chat-pins", ev.channel_id] });
      const id = String(ev.payload.message_id ?? "");
      if (id) patchChatMessage(qc, ev.channel_id, id, (m) => ({ ...m, pinned: Boolean(ev.payload.pinned) }));
      return;
    }
    if (ev.type === "canvas") { void qc.invalidateQueries({ queryKey: ["chat-canvas", ev.channel_id] }); return; }
    if (ev.type === "bookmarks") { void qc.invalidateQueries({ queryKey: ["chat-bookmarks", ev.channel_id] }); return; }
    if (LIST_EVENTS.has(ev.type)) {
      void qc.invalidateQueries({ queryKey: chatChannelsKey });
      void qc.invalidateQueries({ queryKey: ["chat-archived"] });
      if (ev.type === "members") void qc.invalidateQueries({ queryKey: ["chat-members", ev.channel_id] });
      return;
    }
    applyChatEvent(qc, ev, ctx.current.myId);
  });
}
