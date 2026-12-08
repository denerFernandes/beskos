// Pure helpers behind MailService's batch actions: request chunking, failure collection, and the
// expansion of a list row (one conversation) into the messages it stands for in a folder.

// Used when the JMAP session does not advertise maxObjectsInSet / maxObjectsInGet. Well below the
// usual server defaults (Stalwart advertises 500 and more).
export const DEFAULT_MAX_OBJECTS = 200;

// MailActionError reports an Email/set that did not apply to every id: `failed` were refused (or
// were never sent because an earlier chunk threw), out of `total` requested.
export class MailActionError extends Error {
  constructor(public failed: string[], public total: number) {
    super(`mail action failed for ${failed.length} of ${total} messages`);
    this.name = "MailActionError";
  }
}

export function chunk<T>(items: T[], size: number): T[][] {
  const n = Math.max(1, Math.floor(size) || 1);
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
}

// maxObjects reads a core capability limit (maxObjectsInSet / maxObjectsInGet) from the session's
// capabilities, falling back to DEFAULT_MAX_OBJECTS when it is missing or not a positive number.
export function maxObjects(capabilities: Record<string, unknown> | undefined, name: "maxObjectsInSet" | "maxObjectsInGet"): number {
  const core = capabilities?.["urn:ietf:params:jmap:core"] as Record<string, unknown> | undefined;
  const v = core?.[name];
  return typeof v === "number" && v > 0 ? v : DEFAULT_MAX_OBJECTS;
}

// setFailures lists the ids an Email/set response refused (notUpdated / notDestroyed).
export function setFailures(resp: Record<string, unknown>, kind: "update" | "destroy"): string[] {
  const key = kind === "update" ? "notUpdated" : "notDestroyed";
  return Object.keys((resp[key] as Record<string, unknown> | null | undefined) ?? {});
}

// runChunked sends `ids` in chunks of `size` through `send` (one Email/set per chunk) and throws
// MailActionError when any id was refused. A chunk that throws counts all its ids, and every
// chunk not yet sent, as failed: the caller cannot know what the server applied.
export async function runChunked(
  ids: string[], size: number, kind: "update" | "destroy",
  send: (chunk: string[]) => Promise<Record<string, unknown>>,
): Promise<void> {
  const parts = chunk(ids, size);
  const failed: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    try {
      failed.push(...setFailures(await send(parts[i]), kind));
    } catch {
      failed.push(...parts.slice(i).flat());
      break;
    }
  }
  if (failed.length) throw new MailActionError(failed, ids.length);
}

export interface RowRef { id: string; threadId?: string }
export interface ThreadRef { id: string; emailIds: string[] }

// conversationMembers expands list rows into every message of their conversations that lives in
// the scope: `folderId` when the view is a folder, otherwise the row message's own folders (a
// search result). Messages of the thread kept elsewhere (replies in Sent) are left out. The row's
// own message is always included. Order follows the rows; duplicates are dropped.
export function conversationMembers(
  rows: RowRef[], threads: ThreadRef[], mailboxesOf: Map<string, Record<string, boolean>>, folderId: string | null,
): string[] {
  const byThread = new Map(threads.map((th) => [th.id, th.emailIds]));
  const out = new Set<string>();
  for (const row of rows) {
    out.add(row.id);
    const scope = folderId ? [folderId] : Object.keys(mailboxesOf.get(row.id) ?? {}).filter((k) => mailboxesOf.get(row.id)?.[k]);
    for (const id of byThread.get(row.threadId ?? "") ?? []) {
      const boxes = mailboxesOf.get(id) ?? {};
      if (scope.some((s) => boxes[s])) out.add(id);
    }
  }
  return [...out];
}
