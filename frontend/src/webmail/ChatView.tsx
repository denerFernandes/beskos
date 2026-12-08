import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { WebmailSession } from "./auth";
import { backend, type ChatMessage } from "./backend";
import { useChatSocket, useChatSocketStatus } from "./useChatSocket";
import { setCustomEmoji } from "./customEmoji";
import { toast } from "./toast";
import { IcPlus, IcUsers } from "../panel/icons";
import { BookmarkIcon } from "./ChatBits";
import { ChannelPane } from "./ChannelPane";
import { ThreadPanel } from "./ThreadPanel";
import { NewConvoModal } from "./ChatModals";
import { ChatSidebar } from "./ChatSidebar";
import { ChatHitList, type ChatHit } from "./ChatHitList";
import { ChatQuickSwitcher } from "./ChatQuickSwitcher";
import { Spinner } from "./Spinner";
import { chatChannelsKey } from "./chatCache";
import { CHAT_MESSAGE_PARAM } from "./chatLink";
import { setOpenChatChannel } from "./chatFocus";
import { searchEnabled, type ChatScope } from "./chatSearch";
import { typingNames } from "./chatTyping";
import { useTyping } from "./useTyping";
import { useActiveChannel } from "./useActiveChannel";

type OpenThread = { parent: ChatMessage; focusReply?: string };

// Slack-style chat: channels + DMs, real-time messages (WebSocket), reactions, and mentions.
// The caches are kept live app-wide by useChatLive; this view only adds the typing indicator.
export function ChatView({ search, scope, onScope, session, channelParam, onChannel }: {
  search: string; scope: ChatScope | null; onScope: (s: ChatScope | null) => void;
  session: WebmailSession; channelParam?: string; onChannel: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const typing = useTyping();
  const socketStatus = useChatSocketStatus();
  const [showNew, setShowNew] = useState<null | "channel" | "dm">(null);
  const [thread, setThread] = useState<OpenThread | null>(null);
  const [railOpen, setRailOpen] = useState(false); // conversation drawer on mobile
  const [focus, setFocus] = useState<{ channel: string; msg: string } | null>(null); // jump to the message
  const [showSaved, setShowSaved] = useState(false);
  const [switcher, setSwitcher] = useState(false);
  const savedQ = useQuery({ queryKey: ["chat-saved"], queryFn: () => backend.chatSaved(), enabled: showSaved, retry: false });
  // Workspace custom emoji: feeds the global registry (renderRich swaps :name: for an image).
  const emojisQ = useQuery({ queryKey: ["chat-emojis"], queryFn: () => backend.chatEmojis(), retry: false, staleTime: 300000 });
  useEffect(() => { if (emojisQ.data) setCustomEmoji(emojisQ.data); }, [emojisQ.data]);

  const chansQ = useQuery({ queryKey: chatChannelsKey, queryFn: () => backend.chatChannels(), refetchInterval: 30000, retry: false });
  // Names shown in the interface language, at the entry point, so the whole UI agrees: the default
  // channel arrives with its name stored in English, and the self-conversation has no name.
  const channels = useMemo(
    () => (chansQ.data?.channels ?? []).map((c) => (c.is_general ? { ...c, name: t("chat.generalName") }
      : c.is_self ? { ...c, name: t("chat.panel.notesToSelf") } : c)),
    [chansQ.data, t],
  );
  const discover = chansQ.data?.discover ?? [];
  // Archived: the list only brings back the ones THIS person can restore (channel owner or admin).
  const archQ = useQuery({ queryKey: ["chat-archived"], queryFn: () => backend.chatArchivedChannels(), retry: false, staleTime: 60000 });
  // The active channel comes from the URL (shareable link); without it, the last one opened or General.
  const { activeId: active, state: activeState } = useActiveChannel({
    channels, loaded: !!chansQ.data, failed: chansQ.isError, channelParam, scope: session.email, refetch: chansQ.refetch,
  });
  const activeChan = channels.find((c) => c.id === active) ?? null;
  const setActive = onChannel;
  useEffect(() => { setOpenChatChannel(active); return () => setOpenChatChannel(null); }, [active]);

  // Permalink: /mail/chat/<channel>?m=<message> focuses that message once, then leaves the URL clean.
  const [params, setParams] = useSearchParams();
  const linkedMsg = params.get(CHAT_MESSAGE_PARAM);
  useEffect(() => {
    if (!linkedMsg || !channelParam) return;
    setFocus({ channel: channelParam, msg: linkedMsg });
    setParams((p) => { const n = new URLSearchParams(p); n.delete(CHAT_MESSAGE_PARAM); return n; }, { replace: true });
  }, [linkedMsg, channelParam, setParams]);

  // Opens a message hit: only in a conversation that is listed; otherwise it says so.
  const openHit = (h: ChatHit) => {
    if (!channels.some((c) => c.id === h.channel_id)) { toast(t("chat.feed.unavailable")); return; }
    setFocus({ channel: h.channel_id, msg: h.id });
    setActive(h.channel_id);
  };
  const join = async (id: string) => {
    try {
      await backend.chatJoin(id);
      await qc.invalidateQueries({ queryKey: chatChannelsKey });
      setActive(id);
    } catch (e) { toast((e as Error).message); }
  };

  // Presence (online/away): poll every 20s.
  const presenceQ = useQuery({ queryKey: ["chat-presence"], queryFn: () => backend.chatPresence(), refetchInterval: 20000, retry: false });
  const online = useMemo(() => new Set(presenceQ.data?.online ?? []), [presenceQ.data]);
  const presenceOf = (id?: string): string => (id && online.has(id) ? (presenceQ.data?.presence?.[id] ?? "active") : "offline");

  // Message search: across all conversations, or within the one in `scope` (sent by id).
  const term = search.trim();
  const searchActive = searchEnabled(term);
  const searchQ = useQuery({
    queryKey: ["chat-search", term.toLowerCase(), scope?.id ?? ""],
    queryFn: () => backend.chatSearch(term, scope?.id),
    enabled: searchActive,
    retry: false,
  });
  // A hit names its conversation as the list does (the default channel translated, a DM by person).
  const named = <H extends ChatHit>(hits: H[]): H[] =>
    hits.map((h) => { const c = channels.find((x) => x.id === h.channel_id); return c ? { ...h, channel_name: c.name } : h; });

  // "Typing" per conversation and author; a message from the author ends it at once.
  const { sendTyping } = useChatSocket((ev) => {
    if (ev.type === "typing") typing.started(ev.channel_id, String(ev.payload.user_id ?? ""), String(ev.payload.author ?? ""));
    else if (ev.type === "message") typing.stopped(ev.channel_id, String(ev.payload.user_id ?? ""));
  });

  // Ctrl/Cmd+K opens the quick switcher; Esc closes what this view has open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") { e.preventDefault(); setSwitcher(true); return; }
      if (e.key !== "Escape" || switcher || e.defaultPrevented) return;
      if (showNew) setShowNew(null);
      else if (railOpen) setRailOpen(false);
      else if (showSaved) setShowSaved(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [switcher, showNew, railOpen, showSaved]);

  // Closes the thread when switching channels.
  useEffect(() => { setThread(null); setRailOpen(false); }, [active]);

  const listError = (
    <div className="chat-list-error" role="alert">
      <span>{t("chat.feed.channelsError")}</span>
      <button className="chipbtn" onClick={() => void chansQ.refetch()}>{t("common.retry")}</button>
    </div>
  );
  const mainPane = activeChan ? (
    <ChannelPane key={activeChan.id} channel={activeChan} channels={channels} session={session} locale={i18n.language}
      typingNames={typingNames(typing.state, activeChan.id)} onTyping={() => sendTyping(activeChan.id)}
      onOpenThread={(parent, focusReply) => setThread({ parent, focusReply })}
      onSearch={() => onScope({ id: activeChan.id, name: activeChan.name })} onToggleRail={() => setRailOpen(true)}
      focusMsg={focus && focus.channel === activeChan.id ? focus.msg : null} onFocusConsumed={() => setFocus(null)}
      onOpenDM={async (email) => { try { const c = await backend.chatOpenDM(email); onChannel(c.id); } catch (e) { toast((e as Error).message); } }} />
  ) : activeState === "loading" ? <div className="loading"><Spinner /></div>
    : activeState === "error" ? listError
    : activeState === "unavailable" ? <div className="empty">{t("chat.feed.unavailable")}</div>
    : <div className="empty">{t("chat.pickChannel")}</div>;

  return (
    <div className={"chat" + (thread ? " with-thread" : "")}>
      {railOpen && <div className="mgrid-backdrop" onClick={() => setRailOpen(false)} />}
      <aside className={"chat-rail" + (railOpen ? " open" : "")} onClick={() => setRailOpen(false)}>
        <div className="chat-rail-h"><b>{t("chat.title")}</b>
          <div className="grow" />
          <button className={"ib" + (showSaved ? " on" : "")} title={t("chat.saved")} onClick={() => setShowSaved((v) => !v)}><BookmarkIcon size={16} /></button>
          <button className="ib" title={t("chat.newDM")} onClick={() => setShowNew("dm")}><IcUsers size={16} /></button>
          <button className="ib" title={t("chat.newChannel")} onClick={() => setShowNew("channel")}><IcPlus size={16} /></button>
        </div>
        {showSaved ? (
          <ChatHitList title={t("chat.saved")} hits={named(savedQ.data?.saved ?? [])} pending={savedQ.isPending} failed={savedQ.isError}
            emptyText={t("chat.noSaved")} errorText={t("chat.feed.savedError")} locale={i18n.language}
            onRetry={() => void savedQ.refetch()} onPick={(h) => { openHit(h); setShowSaved(false); }} />
        ) : searchActive ? (
          <ChatHitList hits={named(searchQ.data?.results ?? [])} pending={searchQ.isPending} failed={searchQ.isError} term={term}
            title={scope ? t("chat.search.inConversation", { name: scope.name }) : undefined}
            emptyText={t("chat.noResults")} errorText={t("chat.feed.searchError")} locale={i18n.language}
            onRetry={() => void searchQ.refetch()} onPick={openHit} />
        ) : !chansQ.data ? (
          chansQ.isError ? listError : <div className="loading"><Spinner /></div>
        ) : (
          <ChatSidebar channels={channels} discover={discover} archived={archQ.data?.channels ?? []} active={active}
            presenceOf={presenceOf} onOpen={setActive} onJoin={(id) => void join(id)} onNewDM={() => setShowNew("dm")} />
        )}
      </aside>

      <section className="chat-main">
        {socketStatus === "reconnecting" && <div className="chat-reconnecting" role="status">{t("chat.live.reconnecting")}</div>}
        {mainPane}
      </section>

      {thread && activeChan && (
        <ThreadPanel key={thread.parent.id} parentId={thread.parent.id} fallback={thread.parent} channel={activeChan} session={session}
          locale={i18n.language} focusReply={thread.focusReply} onClose={() => setThread(null)} />
      )}

      {showNew && <NewConvoModal mode={showNew} me={session.email} onClose={() => setShowNew(null)}
        onCreated={(id) => { setShowNew(null); void qc.invalidateQueries({ queryKey: chatChannelsKey }); setActive(id); }} />}
      {switcher && <ChatQuickSwitcher channels={channels} onPick={setActive} onClose={() => setSwitcher(false)} />}
    </div>
  );
}
