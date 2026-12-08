// Search helpers for the chat rail. The conversation a search is restricted to travels by id
// (`channel_id`), never by name: names can repeat and can contain spaces.

export interface ChatScope { id: string; name: string }

// Minimum term length, the backend's own: a shorter term matches nothing (see chatTSQuery).
export function searchEnabled(term: string): boolean {
  return term.trim().length >= 2;
}

export interface Snippet { before: string; match: string; after: string }

// The part of a message around the first match of `term` (case-insensitive), cut to about
// `width` characters with an ellipsis where text was left out. Without a match, the start.
export function snippet(body: string, term: string, width = 120): Snippet {
  const text = (body ?? "").replace(/\s+/g, " ").trim();
  const q = term.trim().toLowerCase();
  const at = q ? text.toLowerCase().indexOf(q) : -1;
  if (at < 0) return { before: text.length > width ? text.slice(0, width - 1) + "…" : text, match: "", after: "" };
  const lead = Math.max(0, Math.floor((width - q.length) / 3));
  const start = Math.max(0, at - lead);
  const end = Math.min(text.length, start + width);
  return {
    before: (start > 0 ? "…" : "") + text.slice(start, at),
    match: text.slice(at, at + q.length),
    after: text.slice(at + q.length, end) + (end < text.length ? "…" : ""),
  };
}
