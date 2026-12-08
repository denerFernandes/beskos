import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { WebmailSession } from "./auth";
import { backend, type ChatChannel, type ChatMessage } from "./backend";
import { IcX, IcPaperclip } from "../panel/icons";
import { useFileDrop } from "./useFileDrop";
import { Composer, type ComposerHandle } from "./ChatComposer";
import { MessageRow } from "./ChatMessage";
import { MessageListItems } from "./MessageListItems";
import { Spinner } from "./Spinner";
import { chatThreadKey, useCachedHistory } from "./chatCache";
import { useChatScroll } from "./useChatScroll";
import { useMessageActions } from "./useMessageActions";
import { memberNames, myMemberId, sortMentionNames } from "./mentionNames";
import { findRow, HIGHLIGHT_MS } from "./ChannelMessages";
import { discardSend, retrySend } from "./chatOutbox";

// Thread panel (third column): parent message, replies and a composer that replies to the parent.
// The parent is read live from the channel's cached history (edits, reactions and the reply count
// stay current); `fallback` is the snapshot it was opened with, used when the parent is not loaded.
export function ThreadPanel({ parentId, fallback, channel, session, locale, focusReply, onClose }: {
  parentId: string; fallback: ChatMessage; channel: ChatChannel; session: WebmailSession; locale: string;
  focusReply?: string; onClose: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const cached = useCachedHistory(qc, channel.id);
  const parent = cached?.messages.find((m) => m.id === parentId) ?? fallback;
  const repliesQ = useQuery({ queryKey: chatThreadKey(parentId), queryFn: () => backend.chatReplies(parentId), retry: false });
  const membersQ = useQuery({ queryKey: ["chat-members", channel.id], queryFn: () => backend.chatMembers(channel.id), retry: false });
  const replies = useMemo(() => repliesQ.data?.replies ?? [], [repliesQ.data]);
  const actions = useMessageActions(channel.id);
  const members = useMemo(() => membersQ.data ?? [], [membersQ.data]);
  const meId = myMemberId(members, session.email);
  const mentionNames = useMemo(() => sortMentionNames(memberNames(members)), [members]);
  const isMine = (m: ChatMessage) => m.author_email === session.email && !m.bot_name;
  const canManage = channel.my_role === "owner" || channel.my_role === "manager";
  const refresh = () => { void qc.invalidateQueries({ queryKey: chatThreadKey(parentId) }); };
  const composerRef = useRef<ComposerHandle>(null);
  const { over, handlers } = useFileDrop((files) => composerRef.current?.addFiles(files));

  const scroller = useRef<HTMLDivElement>(null);
  const ids = useMemo(() => [parentId, ...replies.map((m) => m.id)], [parentId, replies]);
  const last = replies[replies.length - 1];
  const [pendingFocus, setPendingFocus] = useState(focusReply ?? null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const { atBottom, newCount, scrollToBottom, onScroll } = useChatScroll({
    scroller, ids, lastMine: !!last && isMine(last), resetKey: parentId, hold: !!pendingFocus, liveTail: true,
  });
  useLayoutEffect(() => {
    if (!pendingFocus) return;
    const row = findRow(scroller.current, pendingFocus);
    if (!row) { if (repliesQ.isFetched) { setPendingFocus(null); scrollToBottom(); } return; } // a reply that no longer exists
    row.scrollIntoView({ block: "center" });
    setHighlight(pendingFocus);
    setPendingFocus(null);
  }, [pendingFocus, ids, repliesQ.isFetched]);
  useEffect(() => {
    if (!highlight) return;
    const tm = window.setTimeout(() => setHighlight(null), HIGHLIGHT_MS);
    return () => window.clearTimeout(tm);
  }, [highlight]);

  const row = (m: ChatMessage, prev?: ChatMessage) => (
    <MessageRow m={m} prev={prev} locale={locale} mine={isMine(m)} canManage={canManage} highlighted={highlight === m.id} meId={meId} memberNames={mentionNames}
      onReact={actions.react} onEdit={actions.edit(m)} onDelete={actions.remove(m)}
      onRetry={(x) => retrySend(qc, x.id)} onDiscard={(x) => discardSend(qc, x.id)} />
  );

  return (
    <aside className="thread-panel" {...handlers}>
      <header className="chat-head"><b>{t("chat.thread")}</b><div className="grow" /><button className="ib" title={t("common.close")} onClick={onClose}><IcX size={15} /></button></header>
      <div className="chat-msgs-wrap">
        <div className="chat-msgs" ref={scroller} onScroll={onScroll}>
          {row(parent)}
          <div className="thread-sep">{t("chat.replies", { count: replies.length })}</div>
          {repliesQ.isPending ? <div className="loading"><Spinner /></div>
            : repliesQ.isError ? (
              <div className="chat-list-error" role="alert">
                <span>{t("chat.feed.threadError")}</span>
                <button className="chipbtn" onClick={() => void repliesQ.refetch()}>{t("common.retry")}</button>
              </div>
            ) : <MessageListItems messages={replies} locale={locale} renderRow={row} />}
        </div>
        {newCount > 0 && !atBottom && (
          <button className="chat-new-pill" onClick={scrollToBottom}>{t("chat.feed.newCount", { count: newCount })}</button>
        )}
      </div>
      <Composer ref={composerRef} channelId={channel.id} members={members} parentId={parentId} onTyping={() => {}} onSent={refresh} />
      {over && <div className="drop-overlay"><div className="drop-card"><IcPaperclip size={22} /> {t("chat.dropHere")}</div></div>}
    </aside>
  );
}
