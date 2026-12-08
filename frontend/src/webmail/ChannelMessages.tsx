import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { TypingIndicator } from "./TypingIndicator";
import { discardSend, retrySend } from "./chatOutbox";
import type { WebmailSession } from "./auth";
import type { ChatChannel, ChatMember, ChatMessage } from "./backend";
import { toast } from "./toast";
import { Spinner } from "./Spinner";
import { MessageRow } from "./ChatMessage";
import { MessageListItems } from "./MessageListItems";
import { ChatReadReceipt } from "./ChatReadReceipt";
import { unreadDividerIndex } from "./chatHistory";
import { useChatHistory, type JumpResult } from "./useChatHistory";
import { useChatScroll } from "./useChatScroll";
import { useReadState } from "./useReadState";
import { useMessageActions } from "./useMessageActions";
import { memberNames, myMemberId, sortMentionNames } from "./mentionNames";

export const HIGHLIGHT_MS = 2500;

// Finds a rendered row by message id (ids from a URL are not trusted inside a CSS selector).
export function findRow(root: HTMLElement | null, id: string): HTMLElement | undefined {
  return Array.from(root?.querySelectorAll<HTMLElement>("[data-mid]") ?? []).find((e) => e.dataset.mid === id);
}

// Message list of a channel: history paging, scroll position, read state and jump to a message.
export function ChannelMessages({ channel, session, locale, members, typingNames = [], target, onTargetConsumed, onOpenThread, onExtractTasks, onForward, onOpenProfile }: {
  channel: ChatChannel; session: WebmailSession; locale: string; members: ChatMember[]; typingNames?: string[];
  target: string | null; onTargetConsumed: () => void;
  onOpenThread: (parent: ChatMessage, focusReply?: string) => void;
  onExtractTasks: (m: ChatMessage) => void; onForward: (id: string) => void; onOpenProfile: (m: ChatMessage) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [focusAtOpen] = useState(target);
  const { query, history, loadOlder, loadNewer, jumpTo, jumpToLatest, find, loadingOlder, loadingNewer } = useChatHistory(channel.id, focusAtOpen);
  const actions = useMessageActions(channel.id);
  const messages = useMemo(() => history?.messages ?? [], [history]);
  const ids = useMemo(() => messages.map((m) => m.id), [messages]);
  const meId = myMemberId(members, session.email);
  const mentionNames = useMemo(() => sortMentionNames(memberNames(members)), [members]);
  const isMine = (m: ChatMessage) => m.author_email === session.email && !m.bot_name;
  const last = messages[messages.length - 1];
  const liveTail = !!history && !history.detached;
  const canManage = channel.my_role === "owner" || channel.my_role === "manager";

  const scroller = useRef<HTMLDivElement>(null);
  const dividerRef = useRef<HTMLDivElement>(null);
  const [scrollTarget, setScrollTarget] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const { atBottom, newCount, scrollToBottom, onScroll } = useChatScroll({
    scroller, ids, lastMine: !!last && isMine(last), resetKey: channel.id,
    hold: !!target || !!scrollTarget, liveTail, initialTarget: () => dividerRef.current,
  });
  const { boundary, markUnread } = useReadState({ channel, messages, atBottom, liveTail, isMine });
  const dividerIdx = unreadDividerIndex(messages, boundary, isMine);

  // Jump to a message (search hit, saved item, pin, permalink): load it in context, then scroll.
  // A thread reply is shown by opening its thread and highlighting the parent here.
  const hasData = !!history;
  useEffect(() => {
    if (!target || !hasData) return;
    let cancelled = false;
    void (async () => {
      let r: JumpResult = { found: false };
      try { r = await jumpTo(target); } catch { /* reported as unavailable below */ }
      if (cancelled) return;
      if (!r.found) { toast(t("chat.feed.messageUnavailable")); scrollToBottom(); }
      else {
        const parent = r.parentId ? find(r.parentId) : undefined;
        if (parent) onOpenThread(parent, target);
        setScrollTarget(r.parentId ?? target);
      }
      onTargetConsumed();
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, hasData]);
  useLayoutEffect(() => {
    if (!scrollTarget) return;
    const row = findRow(scroller.current, scrollTarget);
    if (!row) return; // the window has not rendered yet
    row.scrollIntoView({ block: "center" });
    setHighlight(scrollTarget);
    setScrollTarget(null);
  }, [scrollTarget, ids]);
  useEffect(() => {
    if (!highlight) return;
    const tm = window.setTimeout(() => setHighlight(null), HIGHLIGHT_MS);
    return () => window.clearTimeout(tm);
  }, [highlight]);

  const run = (fn: () => Promise<unknown>) => () => { void fn().catch((e) => toast((e as Error).message)); };
  const toLatest = run(async () => { if (history?.detached) await jumpToLatest(); scrollToBottom(); });
  const showPill = !!history?.detached || (newCount > 0 && !atBottom);

  return (
    <div className="chat-msgs-wrap">
      <div className="chat-msgs" ref={scroller} onScroll={onScroll}>
        {query.isPending ? <div className="loading"><Spinner /></div>
          : !history ? (
            <div className="chat-list-error" role="alert">
              <span>{t("chat.feed.loadError")}</span>
              <button className="chipbtn" onClick={() => void query.refetch()}>{t("common.retry")}</button>
            </div>
          ) : <>
            {history.hasOlder && messages.length > 0 && (
              <button className="chat-loadmore" onClick={run(loadOlder)} disabled={loadingOlder}>{loadingOlder ? <Spinner size={12} /> : t("chat.loadOlder")}</button>
            )}
            {messages.length === 0 ? <div className="empty">{t("chat.firstMessage")}</div> : (
              <MessageListItems messages={messages} locale={locale} dividerIdx={dividerIdx} dividerRef={dividerRef}
                renderRow={(m, prev) => (
                  <MessageRow m={m} prev={prev} locale={locale} mine={isMine(m)} canManage={canManage} highlighted={highlight === m.id} meId={meId} memberNames={mentionNames}
                    onReact={actions.react} onEdit={actions.edit(m)} onDelete={actions.remove(m)} onMarkUnread={() => void markUnread(m)}
                    onExtractTasks={() => onExtractTasks(m)} onForward={() => onForward(m.id)}
                    onSave={run(actions.toggleSave(m))} onOpenThread={(p) => onOpenThread(p)} onOpenProfile={() => onOpenProfile(m)}
                    onRetry={(x) => retrySend(qc, x.id)} onDiscard={(x) => discardSend(qc, x.id)} />
                )} />
            )}
            {history.detached && history.hasNewer && (
              <button className="chat-loadmore" onClick={run(loadNewer)} disabled={loadingNewer}>{loadingNewer ? <Spinner size={12} /> : t("chat.feed.loadNewer")}</button>
            )}
            {liveTail && <ChatReadReceipt last={last} members={members} me={session.email} dm={channel.kind === "dm"} />}
            <TypingIndicator names={typingNames} />
          </>}
      </div>
      {showPill && (
        <button className="chat-new-pill" onClick={toLatest}>
          {history?.detached ? t("chat.feed.jumpToLatest") : t("chat.feed.newCount", { count: newCount })}
        </button>
      )}
    </div>
  );
}
