import type { ChatChannel } from "./backend";

// Ordering and grouping of the conversation rail, plus the unread totals shown outside the chat.

export interface SidebarSections { favorites: ChatChannel[]; channels: ChatChannel[]; dms: ChatChannel[] }

export const isMuted = (c: ChatChannel) => c.notif_pref === "none";

function activityTime(c: ChatChannel): number {
  return c.last_message_at ? Date.parse(c.last_message_at) || 0 : 0;
}

// Most recent activity first; conversations without activity (or a backend that does not send it)
// fall back to the name, so the order is always deterministic.
export function byActivity(a: ChatChannel, b: ChatChannel): number {
  return activityTime(b) - activityTime(a) || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function sidebarSections(channels: ChatChannel[]): SidebarSections {
  const sorted = [...channels].sort(byActivity);
  return {
    favorites: sorted.filter((c) => c.starred),
    channels: sorted.filter((c) => !c.starred && c.kind !== "dm"),
    dms: sorted.filter((c) => !c.starred && c.kind === "dm"),
  };
}

// Keeps the previous order while the rail is frozen (the pointer is over it): ids still present
// keep their places, new ones go on top in their own order, removed ones drop out.
export function stableOrder(prev: string[] | null, next: string[]): string[] {
  if (!prev) return next;
  const present = new Set(next);
  const known = new Set(prev);
  return [...next.filter((id) => !known.has(id)), ...prev.filter((id) => present.has(id))];
}

// Unread messages outside the chat (rail badge, window title): muted conversations do not count.
export function chatUnreadTotal(channels: ChatChannel[] | undefined): number {
  return (channels ?? []).reduce((s, c) => s + (isMuted(c) ? 0 : (c.unread ?? 0)), 0);
}

// Window title with the unread count in front, or the plain title when there is nothing unread.
export function titleWithCount(base: string, count: number): string {
  return count > 0 ? `(${count > 99 ? "99+" : count}) ${base}` : base;
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

// Conversations whose name contains the query (accents and case ignored), most recent first.
export function filterConversations(channels: ChatChannel[], query: string, limit = 12): ChatChannel[] {
  const q = fold(query.trim());
  return [...channels].sort(byActivity).filter((c) => !q || fold(c.name).includes(q)).slice(0, limit);
}
