import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChatMessage } from "./backend";
import { EmojiPicker, pushRecent } from "./EmojiPicker";
import { IcTrash, IcPencil, IcReply, IcForward, IcPin, IcBell, IcMail, IcColumns, IcLink } from "../panel/icons";
import { QUICK } from "./chatUtils";
import { TimeMenu, BookmarkIcon, MenuBackdrop, useEscape } from "./ChatBits";

type Menu = null | "react" | "more" | "remind";

// Hover toolbar of a message row. React, reply, save, pin, edit and delete stay visible; the less
// used actions live in the overflow menu.
export function MessageActions({ m, pinned, canEdit, canDelete, onReact, onReply, onForward, onSave, onTogglePin, onEdit, onDelete,
  onCopyLink, onMarkUnread, onExtractTasks, onRemind }: {
  m: ChatMessage; pinned: boolean; canEdit: boolean; canDelete: boolean;
  onReact: (emoji: string) => void; onReply?: () => void; onForward?: () => void; onSave?: () => void;
  onTogglePin: () => void; onEdit: () => void; onDelete: () => void;
  onCopyLink: () => void; onMarkUnread?: () => void; onExtractTasks?: () => void; onRemind: (d: Date) => void;
}) {
  const { t } = useTranslation();
  const [menu, setMenu] = useState<Menu>(null);
  const [full, setFull] = useState<DOMRect | null>(null);
  const close = () => setMenu(null);
  useEscape(menu !== null, close);
  const pick = (emoji: string) => { onReact(emoji); pushRecent(emoji); };
  const item = (label: string, icon: React.ReactNode, run: () => void) => (
    <button role="menuitem" title={label} aria-label={label} onClick={() => { close(); run(); }}>{icon} {label}</button>
  );

  return (
    <div className="msg-actions">
      <div className="react-wrap">
        <button className="ib sm" title={t("chat.react")} aria-label={t("chat.react")} aria-expanded={menu === "react"} onClick={() => setMenu(menu === "react" ? null : "react")}>☺</button>
        {menu === "react" && (
          <>
            <MenuBackdrop onClose={close} />
            <div className="emoji-pop">
              {QUICK.map((e) => <button key={e} onClick={() => { pick(e); close(); }}>{e}</button>)}
              <button className="more" title={t("chat.emojiMore")} aria-label={t("chat.emojiMore")} onClick={(e) => { setFull(e.currentTarget.getBoundingClientRect()); close(); }}>+</button>
            </div>
          </>
        )}
        {full && <EmojiPicker anchor={full} onClose={() => setFull(null)} onPick={(ch) => { pick(ch); setFull(null); }} />}
      </div>
      {onReply && <button className="ib sm" title={t("chat.reply")} aria-label={t("chat.reply")} onClick={onReply}><IcReply size={13} /></button>}
      {onSave && <button className={"ib sm" + (m.saved ? " saved-on" : "")} title={m.saved ? t("chat.unsaveMsg") : t("chat.saveMsg")} aria-label={m.saved ? t("chat.unsaveMsg") : t("chat.saveMsg")} onClick={onSave}><BookmarkIcon filled={m.saved} /></button>}
      <button className={"ib sm" + (pinned ? " saved-on" : "")} title={pinned ? t("chat.unpin") : t("chat.pin")} aria-label={pinned ? t("chat.unpin") : t("chat.pin")} aria-pressed={pinned} onClick={onTogglePin}><IcPin size={13} /></button>
      {canEdit && <button className="ib sm" title={t("chat.edit")} aria-label={t("chat.edit")} onClick={onEdit}><IcPencil size={13} /></button>}
      {canDelete && <button className="ib sm" title={t("chat.delete")} aria-label={t("chat.delete")} onClick={onDelete}><IcTrash size={13} /></button>}
      <span className="remind-wrap">
        <button className="ib sm" title={t("chat.row.more")} aria-label={t("chat.row.more")} aria-haspopup="menu" aria-expanded={menu === "more"} onClick={() => setMenu(menu === "more" ? null : "more")}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>
        </button>
        {menu === "more" && (
          <>
            <MenuBackdrop onClose={close} />
            <div className="time-menu more-menu" role="menu">
              {item(t("chat.row.copyLink"), <IcLink size={13} />, onCopyLink)}
              {onForward && item(t("chat.forward"), <IcForward size={13} />, onForward)}
              {onMarkUnread && item(t("chat.markUnread"), <IcMail size={13} />, onMarkUnread)}
              {onExtractTasks && m.body.trim() !== "" && item(t("webmail.ai.extractTasks"), <IcColumns size={13} />, onExtractTasks)}
              <button role="menuitem" title={t("chat.remindMe")} aria-label={t("chat.remindMe")} onClick={() => setMenu("remind")}><IcBell size={13} /> {t("chat.remindMe")}</button>
            </div>
          </>
        )}
        {menu === "remind" && <TimeMenu onClose={close} onPick={(d) => { close(); onRemind(d); }} />}
      </span>
    </div>
  );
}
