import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { WebmailSession } from "./auth";
import { backend, type ChatChannel, type ChatMessage, type ChatMember } from "./backend";
import { openRoom } from "./MeetRoom";
import { toast } from "./toast";
import { Avatar } from "./Avatar";
import { IcUsers, IcVideo, IcPhone, IcPaperclip, IcSearch, IcList, IcClock } from "../panel/icons";
import { ExtractTasksModal } from "./ExtractTasksModal";
import { callBody } from "./chatUtils";
import { useFileDrop } from "./useFileDrop";
import { Composer, type ComposerHandle } from "./ChatComposer";
import { ChannelPanel, CanvasTab, PinsTab, FilesLinksTab, MemberProfile } from "./ChatPanel";
import { ScheduledModal, ForwardModal } from "./ChatModals";
import { NotifMenu, type NotifPref } from "./NotifMenu";
import { ChannelMessages } from "./ChannelMessages";

// ---- Channel pane: header, tabs, messages + composer ----
export function ChannelPane({ channel, channels, session, locale, typingNames, onTyping, onOpenThread, onOpenDM, onSearch, onToggleRail, focusMsg, onFocusConsumed }: {
  channel: ChatChannel; channels: ChatChannel[]; session: WebmailSession; locale: string; typingNames?: string[]; onTyping: () => void;
  onOpenThread: (m: ChatMessage, focusReply?: string) => void; onOpenDM: (email: string) => void; onSearch?: (v: string) => void; onToggleRail?: () => void;
  focusMsg?: string | null; onFocusConsumed?: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [panelOpen, setPanelOpen] = useState(false);
  const [tab, setTab] = useState<"messages" | "canvas" | "files" | "pins">("messages");
  const [showSched, setShowSched] = useState(false);
  const [notifPref, setNotifPref] = useState(channel.notif_pref ?? "all");
  const [profile, setProfile] = useState<ChatMember | null>(null);
  // Goes back to Messages when the channel changes.
  useEffect(() => { setTab("messages"); setNotifPref(channel.notif_pref ?? "all"); }, [channel.id, channel.notif_pref]);
  const setPref = async (p: NotifPref) => { setNotifPref(p); try { await backend.chatSetNotifPref(channel.id, p); qc.invalidateQueries({ queryKey: ["chat-channels"] }); } catch (e) { toast((e as Error).message); } };
  const membersQ = useQuery({ queryKey: ["chat-members", channel.id], queryFn: () => backend.chatMembers(channel.id), refetchInterval: 25000, retry: false });

  // Jump target: an external one (search, saved item, permalink) or a pin clicked in this channel.
  const [localFocus, setLocalFocus] = useState<string | null>(null);
  const target = focusMsg ?? localFocus;
  const consumeTarget = () => { onFocusConsumed?.(); setLocalFocus(null); };
  const jumpToPin = (msgId: string) => { setTab("messages"); setLocalFocus(msgId); };
  const [forwarding, setForwarding] = useState<string | null>(null); // id of the message to forward
  const [extracting, setExtracting] = useState<ChatMessage | null>(null); // message to turn into tasks

  // Starts a call (audio/video) reusing Meet/LiveKit: posts the invite in the channel and joins the room.
  const startCall = async (mode: "video" | "audio") => {
    const room = `chat-${channel.id}`;
    try { await backend.chatSend(channel.id, callBody(mode, room)); } catch { /* proceeds anyway */ }
    openRoom(room, mode === "audio");
  };

  // Dragging files onto any point of the channel → becomes an attachment in the composer.
  const composerRef = useRef<ComposerHandle>(null);
  const { over, handlers } = useFileDrop((files) => composerRef.current?.addFiles(files));

  return (
    <div className="chat-pane" {...handlers}>
      <header className="chat-head">
        {onToggleRail && <button className="ib chat-burger" onClick={onToggleRail} aria-label="menu"><IcList size={17} /></button>}
        {channel.kind === "dm" ? <Avatar name={channel.name} userId={channel.other_id} size={28} radius="8px" className="dot-av sm" /> : <span className="hash">#</span>}
        <b>{channel.name}</b>
        {channel.topic && <span className="topic">{channel.topic}</span>}
        <div className="grow" />
        {channel.kind !== "dm" && (membersQ.data?.length ?? 0) > 0 && (
          <button className="member-stack" title={t("chat.members")} onClick={() => setPanelOpen(true)}>
            {(membersQ.data ?? []).slice(0, 4).map((m) => (
              <Avatar key={m.user_id} name={m.name} email={m.email} userId={m.user_id} size={24} className="ms-av" />
            ))}
            <span className="ms-count">{membersQ.data?.length}</span>
          </button>
        )}
        {onSearch && <button className="ib" title={t("chat.searchChannel")} onClick={() => onSearch(`in:${channel.name} `)}><IcSearch size={17} /></button>}
        <NotifMenu pref={notifPref} onPick={(p) => void setPref(p)} />
        <button className="ib" title={t("chat.scheduledTitle")} onClick={() => setShowSched(true)}><IcClock size={17} /></button>
        <button className="ib" title={t("chat.audioCall")} onClick={() => startCall("audio")}><IcPhone size={17} /></button>
        <button className="ib" title={t("chat.videoCall")} onClick={() => startCall("video")}><IcVideo size={18} /></button>
        {channel.kind !== "dm" && <button className="ib" title={t("chat.members")} onClick={() => setPanelOpen(true)}><IcUsers size={18} /></button>}
      </header>
      {showSched && <ScheduledModal onClose={() => setShowSched(false)} />}
      {profile && <MemberProfile member={profile} me={session.email} onClose={() => setProfile(null)} onOpenDM={(e) => { setProfile(null); onOpenDM(e); }} />}
      {/* Extract tasks from the message: reuses the same flow as email (AI → choose → board). */}
      {extracting && (
        <ExtractTasksModal subject={`#${channel.name} · ${extracting.author}`} body={extracting.body}
          sourceEmailId="" onClose={() => setExtracting(null)} />
      )}

      {forwarding && <ForwardModal channels={channels} onClose={() => setForwarding(null)}
        onPick={async (dest) => { try { await backend.chatForward(forwarding, dest); setForwarding(null); toast(t("chat.forwarded")); } catch (e) { toast((e as Error).message); } }} />}
      {channel.kind !== "dm" && (
        <div className="chat-tabs">
          <button className={tab === "messages" ? "on" : ""} onClick={() => setTab("messages")}>{t("chat.messages")}</button>
          <button className={tab === "canvas" ? "on" : ""} onClick={() => setTab("canvas")}>{t("chat.canvas")}</button>
          <button className={tab === "files" ? "on" : ""} onClick={() => setTab("files")}>{t("chat.filesLinks")}</button>
          <button className={tab === "pins" ? "on" : ""} onClick={() => setTab("pins")}>{t("chat.pins")}</button>
        </div>
      )}
      {panelOpen && <ChannelPanel channel={channel} me={session.email} onClose={() => setPanelOpen(false)} />}

      {tab === "canvas" && <div className="chat-tabpane"><CanvasTab channelId={channel.id} /></div>}
      {tab === "pins" && <div className="chat-tabpane"><PinsTab channelId={channel.id} onJump={jumpToPin} /></div>}
      {tab === "files" && <div className="chat-tabpane"><FilesLinksTab channelId={channel.id} onJump={jumpToPin} /></div>}

      {tab === "messages" && <>
        <ChannelMessages channel={channel} session={session} locale={locale} members={membersQ.data ?? []} typingNames={typingNames}
          target={target} onTargetConsumed={consumeTarget} onOpenThread={onOpenThread}
          onExtractTasks={setExtracting} onForward={setForwarding}
          onOpenProfile={(m) => setProfile({ user_id: m.user_id, email: m.author_email, name: m.author, role: "" })} />
        <Composer ref={composerRef} channelId={channel.id} members={membersQ.data ?? []} onTyping={onTyping} dm={channel.kind === "dm"} />
      </>}

      {over && <div className="drop-overlay"><div className="drop-card"><IcPaperclip size={22} /> {t("chat.dropHere")}</div></div>}
    </div>
  );
}
