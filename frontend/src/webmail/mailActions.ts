// Mail list and reader actions as plain functions (no React): which service call each action
// makes, which toast it ends with, and whether it takes the message out of the current view.
// useMailActions wires them to the UI.
import type { MailService } from "../jmap/mail";

export type MailOp =
  | { kind: "move"; dest: string; junk?: boolean }
  | { kind: "archive" }
  | { kind: "trash" }
  | { kind: "destroy" }
  | { kind: "read"; on: boolean }
  | { kind: "star"; on: boolean }
  | { kind: "snooze"; wake: Date };

export type ActionService = Pick<MailService,
  "moveMany" | "markReadMany" | "setStarredMany" | "deleteMany" | "ensureArchiveMailbox" | "ensureSnoozedMailbox" | "conversationIds">;

export interface ActionContext {
  archiveId: string | null;
  trashId: string | null;
  // Registers the wake-up time of a snoozed message with our API (the worker moves it back).
  snooze: (emailId: string, wakeAt: string) => Promise<unknown>;
}

// performMailOp applies `op` to the message ids (already expanded to whole conversations).
export async function performMailOp(svc: ActionService, op: MailOp, ids: string[], ctx: ActionContext): Promise<void> {
  if (!ids.length) return;
  switch (op.kind) {
    case "move": return svc.moveMany(ids, op.dest, op.junk);
    case "archive": return svc.moveMany(ids, ctx.archiveId ?? (await svc.ensureArchiveMailbox()));
    case "trash":
      if (!ctx.trashId) throw new Error("no trash mailbox");
      return svc.moveMany(ids, ctx.trashId);
    case "destroy": return svc.deleteMany(ids);
    case "read": return svc.markReadMany(ids, op.on);
    case "star": return svc.setStarredMany(ids, op.on);
    case "snooze": {
      // The wake-up is registered first: a registration without the move only returns a message
      // to the inbox it never left, while a move without registration would strand it.
      const dest = await svc.ensureSnoozedMailbox();
      const wakeAt = op.wake.toISOString();
      await Promise.all(ids.map((id) => ctx.snooze(id, wakeAt)));
      return svc.moveMany(ids, dest);
    }
  }
}

// opLeavesView: the action takes the messages out of the folder being shown (or, for "mark
// unread", sends the person back to the list), so an open reader showing them closes.
export function opLeavesView(op: MailOp): boolean {
  return op.kind === "move" || op.kind === "archive" || op.kind === "trash" || op.kind === "destroy"
    || op.kind === "snooze" || (op.kind === "read" && !op.on);
}

// opMessage is the i18n key of the success toast, or null for actions that show no toast.
export function opMessage(op: MailOp): string | null {
  switch (op.kind) {
    case "move": return op.junk === true ? "webmail.markedSpam" : op.junk === false ? "webmail.markedNotSpam" : "webmail.moved";
    case "archive": return "webmail.archived";
    case "trash": return "webmail.movedTrash";
    case "destroy": return "webmail.deleted";
    case "snooze": return "webmail.snoozed";
    default: return null;
  }
}
