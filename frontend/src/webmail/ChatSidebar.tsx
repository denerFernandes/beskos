import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { backend, type ArchivedChannel, type ChatChannel } from "./backend";
import { IcChevron } from "../panel/icons";
import { toast } from "./toast";
import { ChannelRow } from "./ChannelRow";
import { sidebarSections, stableOrder } from "./chatRail";
import { chatChannelsKey, patchChannelList } from "./chatCache";

type Section = "favorites" | "channels" | "dms";

// The conversation list: Favorites, Channels and Direct messages, each by recent activity, then
// the archived channels this person can restore and the public channels to discover.
// While the pointer is over the list its order is frozen, so a row never moves under the cursor.
export function ChatSidebar({ channels, discover, archived, active, presenceOf, onOpen, onJoin, onNewDM }: {
  channels: ChatChannel[]; discover: ChatChannel[]; archived: ArchivedChannel[]; active: string | null;
  presenceOf: (id?: string) => string; onOpen: (id: string) => void; onJoin: (id: string) => void; onNewDM: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [frozen, setFrozen] = useState(false);
  const [showArch, setShowArch] = useState(false);
  const lastOrder = useRef<Partial<Record<Section, string[]>>>({});
  const sections = sidebarSections(channels);
  const byId = new Map(channels.map((c) => [c.id, c]));
  const ordered = (sec: Section): ChatChannel[] => {
    const ids = stableOrder(frozen ? lastOrder.current[sec] ?? null : null, sections[sec].map((c) => c.id));
    lastOrder.current[sec] = ids;
    return ids.map((id) => byId.get(id)!).filter(Boolean);
  };

  const star = async (c: ChatChannel) => {
    const starred = !c.starred;
    const set = (v: boolean) => patchChannelList(qc, (d) => ({ ...d, channels: d.channels.map((x) => (x.id === c.id ? { ...x, starred: v } : x)) }));
    set(starred);
    try { await backend.chatSetStar(c.id, starred); }
    catch (e) { set(!starred); toast((e as Error).message); }
  };
  const restore = async (id: string) => {
    try {
      await backend.chatArchiveChannel(id, false);
      void qc.invalidateQueries({ queryKey: chatChannelsKey });
      void qc.invalidateQueries({ queryKey: ["chat-archived"] });
      toast(t("chat.restored"));
    } catch (e) { toast((e as Error).message); }
  };
  const row = (c: ChatChannel) => (
    <ChannelRow key={c.id} c={c} dm={c.kind === "dm"} presence={c.kind === "dm" ? presenceOf(c.other_id) : undefined}
      active={c.id === active} onClick={() => onOpen(c.id)} onStar={() => void star(c)} />
  );
  const favorites = ordered("favorites");
  const dms = ordered("dms");

  return (
    <div className="chat-sidebar" onMouseEnter={() => setFrozen(true)} onMouseLeave={() => setFrozen(false)}>
      {favorites.length > 0 && <><div className="chat-section">{t("chat.sidebar.favorites")}</div>{favorites.map(row)}</>}
      <div className="chat-section">{t("chat.channels")}</div>
      {ordered("channels").map(row)}
      <div className="chat-section">{t("chat.dms")}</div>
      {dms.length > 0 ? dms.map(row) : (
        <div className="chat-dm-hint">
          <span>{t("chat.sidebar.dmEmpty")}</span>
          <button className="chipbtn" onClick={(e) => { e.stopPropagation(); onNewDM(); }}>{t("chat.sidebar.dmStart")}</button>
        </div>
      )}
      {archived.length > 0 && (
        <>
          <button className="chat-section as-toggle" onClick={(e) => { e.stopPropagation(); setShowArch((v) => !v); }}>
            <IcChevron size={13} className={showArch ? "chev-open" : ""} /> {t("chat.archivedSection")} ({archived.length})
          </button>
          {showArch && archived.map((c) => (
            <div key={c.id} className="chan archived">
              <span className="cn"># {c.is_general ? t("chat.generalName") : c.name}</span>
              <button className="join" onClick={() => void restore(c.id)}>{t("chat.restore")}</button>
            </div>
          ))}
        </>
      )}
      {discover.length > 0 && <div className="chat-section">{t("chat.discover")}</div>}
      {discover.map((c) => (
        <button key={c.id} className="chan discover" onClick={() => onJoin(c.id)}>
          # {c.name} <span className="join">{t("chat.join")}</span>
        </button>
      ))}
    </div>
  );
}
