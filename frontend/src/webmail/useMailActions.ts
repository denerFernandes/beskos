// Runs the mail list and reader actions on whole conversations, extracted from MailView.tsx
// (law 1.4). A list row stands for a conversation: each action first expands the rows into the
// conversation's messages in the current folder, then applies to all of them. Permanent deletion
// (Trash/Spam) waits for the confirmation dialog. Failures show a translated error and refresh.
import { useState } from "react";
import type { MailService } from "../jmap/mail";
import { backend } from "./backend";
import { toast } from "./toast";
import { opLeavesView, opMessage, performMailOp, type MailOp } from "./mailActions";

interface UseMailActionsArgs {
  svc: MailService;
  t: (key: string, opts?: Record<string, unknown>) => string;
  // Folder being listed, or null in views that mix folders (search, starred, label).
  folderId: string | null;
  // Trash/Spam listing: "delete" destroys permanently instead of moving to Trash.
  destroyOnDelete: boolean;
  trashId: string | null;
  archiveId: string | null;
  selected: string | null;
  closeEmail: () => void;
  refresh: () => void;
}

export interface RunOptions {
  // Expand each row into its conversation (collapsed list, open reader). False for rows that are
  // single messages and for an already complete id list ("select all N").
  expand: boolean;
  // Runs once the action ends, successful or not (e.g. clears the batch selection).
  after?: () => void;
}

interface PendingDestroy { rowIds: string[]; ids: string[]; after?: () => void }

export function useMailActions(a: UseMailActionsArgs) {
  const [pending, setPending] = useState<PendingDestroy | null>(null);
  const ctx = { archiveId: a.archiveId, trashId: a.trashId, snooze: backend.snoozeEmail };

  function fail(after?: () => void) {
    after?.();
    toast(a.t("webmail.actionFailed"));
    a.refresh();
  }

  function done(op: MailOp, rowIds: string[], ids: string[], after?: () => void) {
    after?.();
    if (opLeavesView(op) && a.selected && (rowIds.includes(a.selected) || ids.includes(a.selected))) a.closeEmail();
    const msg = opMessage(op);
    if (msg) toast(a.t(msg));
    a.refresh();
  }

  async function run(rowIds: string[], op: MailOp, opts: RunOptions): Promise<void> {
    if (!rowIds.length) return;
    try {
      const ids = opts.expand ? await a.svc.conversationIds(rowIds, a.folderId) : rowIds;
      const effective: MailOp = op.kind === "trash" && a.destroyOnDelete ? { kind: "destroy" } : op;
      if (effective.kind === "destroy") { setPending({ rowIds, ids, after: opts.after }); return; }
      await performMailOp(a.svc, effective, ids, ctx);
      done(effective, rowIds, ids, opts.after);
    } catch {
      fail(opts.after);
    }
  }

  async function confirmDestroy(): Promise<void> {
    const p = pending;
    setPending(null);
    if (!p) return;
    try {
      await performMailOp(a.svc, { kind: "destroy" }, p.ids, ctx);
      done({ kind: "destroy" }, p.rowIds, p.ids, p.after);
    } catch {
      fail(p.after);
    }
  }

  return {
    run,
    pendingDestroyCount: pending?.ids.length ?? 0,
    confirmDestroy,
    cancelDestroy: () => setPending(null),
  };
}
