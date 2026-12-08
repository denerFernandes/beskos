import type { ChatMessage } from "./backend";

// One page as returned by GET /api/chat/channels/{id}/messages. `has_newer` and `focus_parent_id`
// come from newer backends only, so every reader treats them as optional.
export interface HistoryPage {
  messages: ChatMessage[];
  has_more: boolean;
  has_newer?: boolean;
  focus_parent_id?: string;
}

// The loaded slice of a channel's top-level messages. Invariant: `messages` is contiguous and
// chronological, so a message between the first and the last loaded one is never missing.
export interface History {
  messages: ChatMessage[];
  hasOlder: boolean;
  // Only for a detached window (opened around a message): there are messages after the last one.
  hasNewer: boolean;
  // True while the slice does not reach the live tail; live messages are not appended then.
  detached: boolean;
  // The message a window was opened around, and the thread parent when that message is a reply.
  focus?: { id: string; parentId?: string };
}

// Half-window size the backend uses for ?around= (25 before, 25 after).
export const AROUND_HALF = 25;

// Microseconds since the epoch. The backend keeps microsecond precision (mark-unread stores
// created_at - 1µs), which Date.parse would drop, so the fraction is read by hand.
export function isoMicros(iso: string): number {
  const m = /^(.*T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(.*)$/.exec(iso);
  if (!m) return (Date.parse(iso) || 0) * 1000;
  const frac = Number((m[2] ?? "").padEnd(6, "0").slice(0, 6));
  return (Date.parse(m[1] + m[3]) || 0) * 1000 + frac;
}

function byTime(a: ChatMessage, b: ChatMessage): number {
  return isoMicros(a.created_at) - isoMicros(b.created_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function sorted(ms: ChatMessage[]): ChatMessage[] {
  return [...ms].sort(byTime);
}

export function fromLatest(page: HistoryPage): History {
  return { messages: sorted(page.messages), hasOlder: page.has_more, hasNewer: false, detached: false };
}

// Merges a fresh latest page into what is loaded. Older pages survive the refetch; messages newer
// than the page (a socket insert that raced the request) are kept. When the page does not overlap
// the loaded slice, keeping both would leave a gap, so the slice restarts from the page.
export function mergeLatest(prev: History | undefined, page: HistoryPage): History {
  const fresh = sorted(page.messages);
  if (!prev || prev.messages.length === 0 || fresh.length === 0) return fromLatest(page);
  const freshIds = new Set(fresh.map((m) => m.id));
  const overlaps = prev.messages.some((m) => freshIds.has(m.id));
  if (!overlaps && page.has_more) return fromLatest(page);
  const firstT = isoMicros(fresh[0].created_at);
  const lastT = isoMicros(fresh[fresh.length - 1].created_at);
  const older = prev.messages.filter((m) => !freshIds.has(m.id) && isoMicros(m.created_at) < firstT);
  const tail = prev.messages.filter((m) => !freshIds.has(m.id) && isoMicros(m.created_at) > lastT);
  return {
    messages: [...older, ...fresh, ...tail],
    hasOlder: older.length > 0 ? prev.hasOlder : page.has_more,
    hasNewer: false,
    detached: false,
  };
}

function union(a: ChatMessage[], b: ChatMessage[]): ChatMessage[] {
  const seen = new Set(a.map((m) => m.id));
  return sorted([...a, ...b.filter((m) => !seen.has(m.id))]);
}

// A page fetched with ?before= the oldest loaded message.
export function prependOlder(prev: History, page: HistoryPage): History {
  return { ...prev, messages: union(prev.messages, page.messages), hasOlder: page.has_more };
}

// A page fetched with ?after= the newest loaded message. Reaching the end re-attaches the slice
// to the live tail. The caller handles a response without `has_newer` (unsupported backend).
export function appendNewer(prev: History, page: HistoryPage): History {
  const more = page.has_newer ?? false;
  return { ...prev, messages: union(prev.messages, page.messages), hasNewer: more, detached: more };
}

// A window fetched with ?around=<focusId>. Without `has_newer`, a full second half means there
// may be more after it.
export function fromWindow(page: HistoryPage, focusId: string): History {
  const messages = sorted(page.messages);
  const pivot = page.focus_parent_id || focusId;
  const idx = messages.findIndex((m) => m.id === pivot);
  const inferred = idx < 0 || messages.length - idx - 1 >= AROUND_HALF;
  const hasNewer = page.has_newer ?? inferred;
  return {
    messages,
    hasOlder: page.has_more,
    hasNewer,
    detached: hasNewer,
    focus: { id: focusId, parentId: page.focus_parent_id || undefined },
  };
}

// A live top-level message (socket or REST response). Ignored while a detached window does not
// reach the tail: appending it would create a gap.
export function upsertLive(prev: History, msg: ChatMessage): History {
  if (msg.parent_id) return prev;
  if (prev.messages.some((m) => m.id === msg.id)) return prev;
  if (prev.detached && prev.hasNewer) return prev;
  return { ...prev, messages: union(prev.messages, [msg]) };
}

export function mapMessages(prev: History, fn: (m: ChatMessage) => ChatMessage): History {
  let changed = false;
  const messages = prev.messages.map((m) => {
    const n = fn(m);
    if (n !== m) changed = true;
    return n;
  });
  return changed ? { ...prev, messages } : prev;
}

// Index of the "new messages" divider: the first message newer than the read boundary. Anything
// up to the reader's own latest message counts as read, so the divider never sits above it.
// Returns -1 when there is nothing unread among the loaded messages.
export function unreadDividerIndex(messages: ChatMessage[], boundary: number | null, isMine: (m: ChatMessage) => boolean): number {
  if (boundary == null) return -1;
  let idx = messages.findIndex((m) => isoMicros(m.created_at) > boundary);
  if (idx < 0) return -1;
  for (let i = messages.length - 1; i >= idx; i--) {
    if (isMine(messages[i])) { idx = i + 1; break; }
  }
  return idx < messages.length ? idx : -1;
}
