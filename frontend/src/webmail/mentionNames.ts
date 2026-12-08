import type { ChatMember } from "./backend";

// Known member names for mention rendering. A mention token is one word, so "@Mary Ann" would
// highlight only "@Mary"; matching against the channel's display names highlights the whole name.

const WORD_CHAR = /[\p{L}\p{N}_]/u;

/** Distinct, non-empty display names, longest first so "Ana Maria" wins over "Ana". */
export function sortMentionNames(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const n of names) {
    const v = n.trim();
    const k = v.toLowerCase();
    if (v && !seen.has(k)) { seen.add(k); out.push(v); }
  }
  return out.sort((a, b) => b.length - a.length);
}

/**
 * The full "@Name" token starting at `idx` (which must point at "@") when a known name follows it,
 * or null. Case-insensitive; the name must end at a word boundary ("@Ana" does not match "@Anabel").
 */
export function knownMentionAt(text: string, idx: number, sortedNames: string[]): string | null {
  if (text[idx] !== "@") return null;
  for (const name of sortedNames) {
    const end = idx + 1 + name.length;
    if (text.slice(idx + 1, end).toLowerCase() !== name.toLowerCase()) continue;
    const next = text.slice(end).match(/^\p{L}|^\p{N}|^_/u);
    if (next && WORD_CHAR.test(next[0])) continue;
    return text.slice(idx, end);
  }
  return null;
}

/** The member list's display names. */
export function memberNames(members: Pick<ChatMember, "name">[]): string[] {
  return members.map((m) => m.name).filter(Boolean);
}

/** The signed-in user's id as the channel's member list knows it. */
export function myMemberId(members: Pick<ChatMember, "email" | "user_id">[], email: string): string | undefined {
  const e = email.toLowerCase();
  return members.find((m) => m.email.toLowerCase() === e)?.user_id;
}

/**
 * True when the message addresses this user directly or the whole channel. REST messages carry
 * `mentions_me`; a websocket message does not (it goes to many recipients), so it is derived from
 * `mentions` and `mentions_all`. The author's own message never mentions them.
 */
export function mentionsUser(m: { mentions?: string[]; mentions_all?: boolean; mentions_me?: boolean; user_id?: string }, userId?: string): boolean {
  if (typeof m.mentions_me === "boolean") return m.mentions_me;
  if (userId && m.user_id === userId) return false;
  return !!m.mentions_all || (!!userId && !!m.mentions?.includes(userId));
}
