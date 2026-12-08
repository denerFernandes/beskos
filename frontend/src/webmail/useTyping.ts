import { useCallback, useEffect, useState } from "react";
import { addTyping, clearTyping, nextExpiry, pruneTyping, type TypingState } from "./chatTyping";

// Live "is typing" state for every conversation, with ONE cleanup timer set to the next expiry.
export function useTyping() {
  const [state, setState] = useState<TypingState>({});

  useEffect(() => {
    const next = nextExpiry(state);
    if (next === null) return;
    const tm = window.setTimeout(() => setState((s) => pruneTyping(s, Date.now())), Math.max(0, next - Date.now()) + 20);
    return () => window.clearTimeout(tm);
  }, [state]);

  const started = useCallback((channelId: string, userId: string, author: string) => {
    setState((s) => addTyping(pruneTyping(s, Date.now()), channelId, userId, author, Date.now()));
  }, []);
  const stopped = useCallback((channelId: string, userId: string) => {
    setState((s) => clearTyping(s, channelId, userId));
  }, []);

  return { state, started, stopped };
}
