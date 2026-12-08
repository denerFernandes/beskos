import { useEffect, useRef, useState } from "react";
import type { ChatChannel } from "./backend";

const LAST_KEY = "chat.lastChannel";

// Conversation to open when the URL names none: the last one opened (if still listed), else the
// General channel, else the first channel. Never an arbitrary direct message.
export function pickDefaultChannel(channels: ChatChannel[], lastId: string | null): string | null {
  if (lastId && channels.some((c) => c.id === lastId)) return lastId;
  return (channels.find((c) => c.is_general) ?? channels.find((c) => c.kind !== "dm"))?.id ?? null;
}

function readLast(scope: string): string | null {
  try { return localStorage.getItem(`${LAST_KEY}:${scope}`); } catch { return null; }
}
function writeLast(scope: string, id: string) {
  try { localStorage.setItem(`${LAST_KEY}:${scope}`, id); } catch { /* storage unavailable: no memory */ }
}

export type ActiveState = "loading" | "error" | "ready" | "unavailable" | "empty";

// Resolves the open conversation. A URL id missing from the list (just created or joined) triggers
// one refetch and shows "loading" meanwhile; still missing afterwards, it is "unavailable" (archived,
// removed or not a member) — another conversation is never opened in its place.
export function useActiveChannel({ channels, loaded, failed, channelParam, scope, refetch }: {
  channels: ChatChannel[]; loaded: boolean; failed: boolean; channelParam?: string; scope: string; refetch: () => Promise<unknown>;
}): { activeId: string | null; state: ActiveState } {
  const [checked, setChecked] = useState<string | null>(null);
  const inflight = useRef<string | null>(null);
  const listed = !!channelParam && channels.some((c) => c.id === channelParam);
  const missing = loaded && !!channelParam && !listed;
  useEffect(() => {
    if (!missing || !channelParam || checked === channelParam || inflight.current === channelParam) return;
    const p = channelParam;
    inflight.current = p;
    void refetch().finally(() => { inflight.current = null; setChecked(p); });
  }, [missing, checked, channelParam, refetch]);

  let activeId: string | null = null;
  let state: ActiveState;
  if (!loaded) state = failed ? "error" : "loading";
  else if (channelParam) {
    if (listed) { activeId = channelParam; state = "ready"; }
    else state = checked === channelParam ? "unavailable" : "loading";
  } else {
    activeId = pickDefaultChannel(channels, readLast(scope));
    state = activeId ? "ready" : "empty";
  }

  useEffect(() => { if (state === "ready" && activeId) writeLast(scope, activeId); }, [state, activeId, scope]);
  return { activeId, state };
}
