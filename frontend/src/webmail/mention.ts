// Pure helpers for the @mention autocomplete: find the query at the caret and splice the pick in.

// A mention word: letters/digits (any script) plus "." "_" "-" inside, never ending in punctuation.
const WORD = "[\\p{L}\\p{N}_](?:[\\p{L}\\p{N}._\\-]*[\\p{L}\\p{N}_])?";
const QUERY_AT_END = /(?:^|[\s(])@([\p{L}\p{N}._\-]*)$/u;

/** Source of the mention token, shared with the message renderer. */
export const MENTION_TOKEN = `@${WORD}`;

export interface MentionQuery { query: string; start: number } // start = index of the "@"

/** The mention being typed right before the caret, or null when the caret is not inside one. */
export function mentionQueryAt(text: string, caret: number): MentionQuery | null {
  const before = text.slice(0, caret);
  const m = QUERY_AT_END.exec(before);
  if (!m) return null;
  return { query: m[1], start: before.length - m[1].length - 1 };
}

/** Replaces the "@query" ending at the caret with `@insert ` and returns the new text and caret. */
export function applyMention(text: string, caret: number, insert: string): { text: string; caret: number } {
  const q = mentionQueryAt(text, caret);
  if (!q) return { text, caret };
  const ins = `@${insert} `;
  return { text: text.slice(0, q.start) + ins + text.slice(caret), caret: q.start + ins.length };
}
