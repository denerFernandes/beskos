// Folder management (Mailbox/set): create, rename, delete, and the Archive/Snoozed folders the
// webmail creates on demand. Used by MailService, which keeps the public methods.
import { USING_MAIL, type JmapClient } from "./client";
import type { Mailbox } from "./types";

export async function createMailbox(c: JmapClient, accountId: string, name: string, parentId?: string): Promise<string> {
  const [r] = await c.request(USING_MAIL, [
    ["Mailbox/set", { accountId, create: { nm: { name, parentId: parentId ?? null } } }, "0"],
  ]);
  const box = ((r.created as Record<string, { id: string }>) ?? {})["nm"];
  if (!box) throw new Error(`mailbox create failed: ${JSON.stringify(r.notCreated)}`);
  return box.id;
}

// ensureArchiveMailbox returns the Archive folder (role archive), creating it when missing. If the
// server refuses the role on create, the folder is created by name alone.
export async function ensureArchiveMailbox(c: JmapClient, accountId: string, boxes: Mailbox[]): Promise<string> {
  const found = boxes.find((b) => b.role === "archive");
  if (found) return found.id;
  const withRole = await c.request(USING_MAIL, [
    ["Mailbox/set", { accountId, create: { arch: { name: "Archive", role: "archive", parentId: null } } }, "0"],
  ]).then(([r]) => (r.created as Record<string, { id: string }> | undefined)?.["arch"]?.id).catch(() => undefined);
  if (withRole) return withRole;
  const [r2] = await c.request(USING_MAIL, [
    ["Mailbox/set", { accountId, create: { arch: { name: "Archive", parentId: null } } }, "0"],
  ]);
  const created = (r2.created as Record<string, { id: string }>) ?? {};
  if (created["arch"]) return created["arch"].id;
  throw new Error(`archive mailbox create failed: ${JSON.stringify(r2.notCreated)}`);
}

// ensureSnoozedMailbox returns the "Snoozed" folder (no standard JMAP role), creating it when
// missing. It holds postponed messages until the worker returns them.
export async function ensureSnoozedMailbox(c: JmapClient, accountId: string, boxes: Mailbox[]): Promise<string> {
  const found = boxes.find((b) => b.name.toLowerCase() === "snoozed");
  if (found) return found.id;
  return createMailbox(c, accountId, "Snoozed");
}

export async function renameMailbox(c: JmapClient, accountId: string, id: string, name: string): Promise<void> {
  const [r] = await c.request(USING_MAIL, [
    ["Mailbox/set", { accountId, update: { [id]: { name } } }, "0"],
  ]);
  if ((r.notUpdated as Record<string, unknown> | undefined)?.[id]) throw new Error("rename failed");
}

// deleteMailbox deletes the folder WITHOUT removing its emails (onDestroyRemoveEmails absent): the
// server refuses a non-empty folder, and the error says why ("notEmpty" or "hasChild").
export async function deleteMailbox(c: JmapClient, accountId: string, id: string): Promise<void> {
  const [r] = await c.request(USING_MAIL, [
    ["Mailbox/set", { accountId, destroy: [id] }, "0"],
  ]);
  const nd = (r.notDestroyed as Record<string, { type?: string }> | undefined) ?? {};
  if (nd[id]) throw new Error(nd[id].type === "mailboxHasChild" ? "hasChild" : "notEmpty");
}
