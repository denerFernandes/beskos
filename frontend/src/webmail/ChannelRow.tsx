import { useTranslation } from "react-i18next";
import type { ChatChannel } from "./backend";
import { Avatar } from "./Avatar";
import { IcStar } from "../panel/icons";
import { isMuted } from "./chatRail";

const BellOff = () => (
  <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M13.7 21a2 2 0 0 1-3.4 0" /><path d="M18.6 13.1A17 17 0 0 1 18 8a6 6 0 0 0-9.3-5" /><path d="M6.3 6.3A6 6 0 0 0 6 8c0 7-3 9-3 9h14" /><path d="M2 2l20 20" />
  </svg>
);

// One conversation in the chat rail: channel (#) or direct message (avatar + presence), with the
// unread count, a separate "@" count for mentions, and a hover action that stars it.
// A muted conversation shows a muted icon and is never bold nor counted.
export function ChannelRow({ c, active, dm, presence, onClick, onStar }: {
  c: ChatChannel; active: boolean; dm?: boolean; presence?: string; onClick: () => void; onStar?: () => void;
}) {
  const { t } = useTranslation();
  const muted = isMuted(c);
  const unread = muted ? 0 : (c.unread ?? 0);
  const mentions = c.mention_count ?? 0;
  const pres = presence ?? "offline";
  const cls = "chan" + (active ? " on" : "") + (unread > 0 ? " unread" : "") + (muted ? " muted" : "");
  return (
    <div className="chan-row">
      <button className={cls} onClick={onClick}>
        {dm ? (
          <span className="dot-wrap" title={t("presence." + (pres === "offline" ? "offline" : pres))}>
            <Avatar name={c.name} userId={c.other_id} size={36} radius="9px" className="dot-av" />
            <span className={"presence " + pres} />
          </span>
        ) : <span className="hash">#</span>}
        <span className="cn">{c.name}</span>
        {muted && <span className="chan-muted" title={t("chat.sidebar.muted")} aria-label={t("chat.sidebar.muted")}><BellOff /></span>}
        {mentions > 0 && <span className="c at" title={t("chat.sidebar.mentions", { count: mentions })}>@{mentions > 99 ? "99+" : mentions}</span>}
        {unread > 0 && <span className="c">{unread > 99 ? "99+" : unread}</span>}
      </button>
      {onStar && (
        <button className={"chan-star" + (c.starred ? " on" : "")} onClick={onStar}
          title={t(c.starred ? "chat.sidebar.unstar" : "chat.sidebar.star")} aria-label={t(c.starred ? "chat.sidebar.unstar" : "chat.sidebar.star")}>
          <IcStar size={14} filled={!!c.starred} />
        </button>
      )}
    </div>
  );
}
