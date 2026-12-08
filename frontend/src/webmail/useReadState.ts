import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { backend, type ChatChannel, type ChatMessage } from "./backend";
import { isoMicros } from "./chatHistory";
import { toast } from "./toast";

function subscribeVisibility(cb: () => void) {
  document.addEventListener("visibilitychange", cb);
  return () => document.removeEventListener("visibilitychange", cb);
}
export function useDocumentVisible(): boolean {
  return useSyncExternalStore(subscribeVisibility, () => document.visibilityState === "visible", () => true);
}

interface Options {
  channel: ChatChannel;
  messages: ChatMessage[];
  atBottom: boolean;
  liveTail: boolean;
  isMine: (m: ChatMessage) => boolean;
}

// Read state of the open conversation.
// - `boundary` (µs) places the "new messages" divider; it is captured when the conversation opens
//   and only moves when the reader writes, marks unread, or new messages arrive while away.
// - The channel is marked read (POST /read) only while the page is visible and the reader is at
//   the live bottom. "Mark unread" holds that until the reader leaves the conversation or writes.
export function useReadState({ channel, messages, atBottom, liveTail, isMine }: Options) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const visible = useDocumentVisible();
  const initial = channel.last_read_at ? isoMicros(channel.last_read_at) : null;
  const [boundary, setBoundary] = useState<number | null>(initial);
  const readUpTo = useRef<number>(initial ?? 0); // what the server considers read
  const hold = useRef(false);
  const last = messages[messages.length - 1];
  const lastT = last ? isoMicros(last.created_at) : 0;
  const reading = visible && atBottom && liveTail;

  // A message of the reader at the tail: everything above it is read; it also ends a held "unread".
  // A message from someone else while the reader is away re-arms the divider at the read position.
  const lastId = last?.id;
  useEffect(() => {
    if (!last) return;
    if (isMine(last)) {
      hold.current = false;
      setBoundary((b) => Math.max(b ?? 0, lastT));
    } else if (!reading) {
      setBoundary((b) => (b == null || b >= lastT ? readUpTo.current : b));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastId]);

  useEffect(() => {
    if (!reading || hold.current || !last || lastT <= readUpTo.current) return;
    const before = readUpTo.current;
    readUpTo.current = lastT;
    backend.chatMarkRead(channel.id)
      .then(() => qc.invalidateQueries({ queryKey: ["chat-channels"] }))
      .catch(() => { if (readUpTo.current === lastT) readUpTo.current = before; }); // retried on the next trigger
  }, [reading, lastT, last, channel.id, qc]);

  const markUnread = async (m: ChatMessage) => {
    const at = isoMicros(m.created_at) - 1;
    hold.current = true;
    try {
      await backend.chatMarkUnread(m.id);
      readUpTo.current = at;
      setBoundary(at);
      void qc.invalidateQueries({ queryKey: ["chat-channels"] });
      toast(t("chat.markedUnread"));
    } catch (e) {
      hold.current = false;
      toast((e as Error).message);
    }
  };

  return { boundary, markUnread };
}
