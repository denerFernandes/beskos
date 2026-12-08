// "Is typing" state: one entry per conversation and author, each with its own expiry. The composer
// sends a typing event at most every 2 seconds, so an entry outlives that gap and does not flicker.
export const TYPING_TTL_MS = 6000;

export interface TypingEntry { channelId: string; userId: string; author: string; expires: number }
export type TypingState = Record<string, TypingEntry>;

const key = (channelId: string, userId: string) => `${channelId}|${userId}`;

export function addTyping(s: TypingState, channelId: string, userId: string, author: string, now: number): TypingState {
  const id = userId || author;
  if (!channelId || !id) return s;
  return { ...s, [key(channelId, id)]: { channelId, userId: id, author: author || id, expires: now + TYPING_TTL_MS } };
}

// A message from the author ends their "typing" in that conversation at once.
export function clearTyping(s: TypingState, channelId: string, userId: string): TypingState {
  const k = key(channelId, userId);
  if (!(k in s)) return s;
  const n = { ...s };
  delete n[k];
  return n;
}

export function pruneTyping(s: TypingState, now: number): TypingState {
  const stale = Object.keys(s).filter((k) => s[k].expires <= now);
  if (stale.length === 0) return s;
  const n = { ...s };
  stale.forEach((k) => delete n[k]);
  return n;
}

// Earliest expiry, so a single timer can wake up exactly when the next entry ends.
export function nextExpiry(s: TypingState): number | null {
  let min: number | null = null;
  for (const e of Object.values(s)) if (min === null || e.expires < min) min = e.expires;
  return min;
}

// Authors typing in a conversation, in a stable (alphabetical) order.
export function typingNames(s: TypingState, channelId: string): string[] {
  return Object.values(s).filter((e) => e.channelId === channelId).map((e) => e.author).sort((a, b) => a.localeCompare(b));
}

// Translation key and values for the indicator: one name, two names, or "several people".
export function typingLabel(names: string[]): { key: string; values: Record<string, string> } | null {
  if (names.length === 0) return null;
  if (names.length === 1) return { key: "chat.typing", values: { name: names[0] } };
  if (names.length === 2) return { key: "chat.live.typingTwo", values: { a: names[0], b: names[1] } };
  return { key: "chat.live.typingMany", values: {} };
}
