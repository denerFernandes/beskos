import { useTranslation } from "react-i18next";
import type { ChatMember, ChatMessage } from "./backend";

// Who has read up to the last message (their last_read_at is at or after its created_at).
export function ChatReadReceipt({ last, members, me, dm }: { last?: ChatMessage; members: ChatMember[]; me: string; dm: boolean }) {
  const { t } = useTranslation();
  if (!last || last.deleted) return null;
  const lastTs = new Date(last.created_at).getTime();
  const readers = members.filter((mem) => mem.email !== last.author_email && mem.email !== me && mem.last_read_at && new Date(mem.last_read_at).getTime() >= lastTs);
  if (readers.length === 0) return null;
  const label = dm
    ? t("chat.seen")
    : t("chat.seenBy", { names: readers.slice(0, 3).map((r) => r.name || r.email).join(", ") }) + (readers.length > 3 ? ` +${readers.length - 3}` : "");
  return <div className="read-receipt">✓ {label}</div>;
}
