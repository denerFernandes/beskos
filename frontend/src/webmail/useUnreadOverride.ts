import { useCallback, useEffect, useState } from "react";
import type { Mailbox } from "../jmap/types";

// The server's unread counter can diverge from the folder's content (a folder showing "1 unread"
// with nothing unread in it). While "unread only" lists a folder, the query total is the real
// count. It is recorded together with the server count seen at that moment, and it drives the
// badge only while the server still reports that same count: once the server number moves (mail
// read, new mail), the server is followed again.
interface Measured { real: number; server: number }

export function useUnreadOverride({ folders, activeFolder, total, measuring }: {
  folders: Mailbox[];
  activeFolder: string | null;
  total: number | undefined;
  measuring: boolean;
}) {
  const [measured, setMeasured] = useState<Record<string, Measured>>({});
  const server = folders.find((f) => f.id === activeFolder)?.unreadEmails;

  useEffect(() => {
    if (!measuring || !activeFolder || total === undefined || server === undefined) return;
    setMeasured((v) => {
      const cur = v[activeFolder];
      if (cur && cur.real === total && cur.server === server) return v;
      return { ...v, [activeFolder]: { real: total, server } };
    });
  }, [measuring, activeFolder, total, server]);

  const unreadOf = useCallback((f: Mailbox) => unreadCount(f, measured[f.id]), [measured]);
  return { unreadOf };
}

// unreadCount is the number a folder badge shows.
export function unreadCount(f: Mailbox, m: Measured | undefined): number {
  return m && m.server === f.unreadEmails ? m.real : f.unreadEmails;
}
