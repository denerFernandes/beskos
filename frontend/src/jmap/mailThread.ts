// Which messages of a conversation the reader shows. Pure, so it is tested without a server.
import type { EmailFull } from "./types";

// visibleThread orders a conversation chronologically and keeps what the person reads as the
// conversation:
//   - the opened message is always kept;
//   - drafts ($draft: unsent replies, scheduled or undo-pending messages) are left out;
//   - messages only in an excluded folder (Trash, Spam) are left out, unless the opened message
//     is itself in one of those folders;
//   - the same message in two folders (sent to oneself: Sent and Inbox share the Message-ID) is
//     shown once. Messages without a Message-ID are never merged.
export function visibleThread(list: EmailFull[], openedId: string, excludedBoxes: string[]): EmailFull[] {
  const excluded = new Set(excludedBoxes);
  const boxesOf = (e: EmailFull) => Object.keys(e.mailboxIds ?? {}).filter((k) => e.mailboxIds?.[k]);
  const onlyExcluded = (e: EmailFull) => { const b = boxesOf(e); return b.length > 0 && b.every((k) => excluded.has(k)); };
  const opened = list.find((e) => e.id === openedId);
  const showExcluded = !!opened && boxesOf(opened).some((k) => excluded.has(k));

  const kept = list.filter((e) => {
    if (e.id === openedId) return true;
    if (e.keywords?.$draft) return false;
    if (!showExcluded && onlyExcluded(e)) return false;
    return true;
  });
  const sorted = kept.sort((a, b) => (a.receivedAt ?? "").localeCompare(b.receivedAt ?? ""));
  const seen = new Set<string>();
  return sorted.filter((e) => {
    const mid = (e.messageId ?? []).join(",");
    if (!mid) return true;
    if (seen.has(mid)) return false;
    seen.add(mid);
    return true;
  });
}

// replyTarget is the message the reader's actions (reply, forward, label) act on: the newest one
// that is not a draft, or the newest one when every message is a draft.
export function replyTarget(msgs: EmailFull[]): EmailFull | undefined {
  for (let i = msgs.length - 1; i >= 0; i--) if (!msgs[i].keywords?.$draft) return msgs[i];
  return msgs[msgs.length - 1];
}
