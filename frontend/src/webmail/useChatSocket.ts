import { useEffect, useRef, useSyncExternalStore } from "react";
import {
  chatSocketStatus, onChatSocketReconnect, sendChatTyping, subscribeChatSocket, subscribeChatSocketStatus,
  type ChatSocketEvent, type ChatSocketStatus,
} from "./chatSocket";

export type { ChatSocketEvent, ChatSocketStatus };

// Subscribes to the shared chat WebSocket (see chatSocket.ts): every caller shares ONE connection.
// Sends only "typing"; everything else travels via REST + push events.
export function useChatSocket(onEvent: (ev: ChatSocketEvent) => void): { sendTyping: (channelId: string) => void } {
  const cb = useRef(onEvent);
  cb.current = onEvent;
  useEffect(() => subscribeChatSocket((ev) => cb.current(ev)), []);
  return { sendTyping: sendChatTyping };
}

export function useChatSocketStatus(): ChatSocketStatus {
  return useSyncExternalStore(subscribeChatSocketStatus, chatSocketStatus, () => "connecting");
}

// Runs `fn` each time a dropped connection comes back.
export function useChatSocketReconnect(fn: () => void): void {
  const cb = useRef(fn);
  cb.current = fn;
  useEffect(() => onChatSocketReconnect(() => cb.current()), []);
}
