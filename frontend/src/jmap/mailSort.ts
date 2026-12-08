// Order of a mail list and the search scope, shared by the JMAP queries and the substring
// fallback of the search box. Pure, so it is tested without a server.
import type { EmailSummary } from "./types";

export interface ListSort {
  property: "receivedAt" | "from" | "subject";
  isAscending: boolean;
}

export const NEWEST_FIRST: ListSort = { property: "receivedAt", isAscending: false };

// jmapSort is the Email/query `sort` for a list order. Sender and subject fall back to the newest
// first among equal values, so a page boundary never splits ties at random.
export function jmapSort(sort: ListSort): Record<string, unknown>[] {
  if (sort.property === "receivedAt") return [{ property: "receivedAt", isAscending: sort.isAscending }];
  return [{ property: sort.property, isAscending: sort.isAscending }, { property: "receivedAt", isAscending: false }];
}

// sortSummaries orders messages already in memory the same way jmapSort orders them on the server.
export function sortSummaries(list: EmailSummary[], sort: ListSort): EmailSummary[] {
  const dir = sort.isAscending ? 1 : -1;
  const key = (e: EmailSummary) => sort.property === "from"
    ? (e.from?.[0]?.name || e.from?.[0]?.email || "")
    : sort.property === "subject" ? (e.subject || "") : (e.receivedAt || "");
  return [...list].sort((a, b) => {
    const byKey = sort.property === "receivedAt"
      ? key(a).localeCompare(key(b))
      : key(a).localeCompare(key(b), undefined, { sensitivity: "base" });
    if (byKey !== 0) return dir * byKey;
    return (b.receivedAt || "").localeCompare(a.receivedAt || "");
  });
}

// withoutMailboxes narrows a filter to messages outside the given folders (Trash and Spam for the
// search box). Returns the filter unchanged when there is nothing to leave out.
export function withoutMailboxes(filter: Record<string, unknown> | null, exclude: string[]): Record<string, unknown> | null {
  if (!exclude.length) return filter;
  const not = { operator: "NOT", conditions: exclude.map((id) => ({ inMailbox: id })) };
  return filter ? { operator: "AND", conditions: [filter, not] } : not;
}
