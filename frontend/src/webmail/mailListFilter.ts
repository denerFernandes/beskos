// JMAP filters behind the mail list. Pure, so the list and "select all N" are tested against the
// same rules without a server.

type Filter = Record<string, unknown>;

// What the list is showing, in the order MailView resolves it: an advanced search wins over the
// search box, which wins over Starred, a label, the address/unread filter and the plain folder.
export interface ListView {
  advFilter: Filter | null;
  search: string;
  starred: boolean;
  labelKeyword: string | null;
  activeFolder: string | null;
  addrFilter: string;
  unreadOnly: boolean;
}

// addressFilter limits the folder to messages addressed (to/cc) to one of the person's addresses
// and/or to unread messages. Null when neither is on.
export function addressFilter(activeFolder: string | null, addr: string, unreadOnly: boolean): Filter | null {
  if ((!addr && !unreadOnly) || !activeFolder) return null;
  const conditions: Filter[] = [{ inMailbox: activeFolder }];
  if (addr) conditions.push({ operator: "OR", conditions: [{ to: addr }, { cc: addr }] });
  if (unreadOnly) conditions.push({ notKeyword: "$seen" });
  return { operator: "AND", conditions };
}

// selectAllFilter is the filter that lists every message of the current view, for "select all N".
// Null when the view cannot be reproduced as one filter: the search box runs a full-text search
// with a substring fallback over recent mail, so its matches are not a single query.
export function selectAllFilter(v: ListView): Filter | null {
  if (v.advFilter) return v.advFilter;
  if (v.search) return null;
  if (v.starred) return { hasKeyword: "$flagged" };
  if (v.labelKeyword) return { hasKeyword: v.labelKeyword };
  const addr = addressFilter(v.activeFolder, v.addrFilter, v.unreadOnly);
  if (addr) return addr;
  return v.activeFolder ? { inMailbox: v.activeFolder } : null;
}

// filterKey changes whenever the result set changes for the same view (search term, advanced
// search, address or unread filter): the list then goes back to its first page.
export function filterKey(v: Pick<ListView, "search" | "advFilter" | "addrFilter" | "unreadOnly">): string {
  return JSON.stringify([v.search, v.advFilter, v.addrFilter, v.unreadOnly]);
}
