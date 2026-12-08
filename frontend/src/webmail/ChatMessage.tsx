import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, backend, type ChatMessage } from "./backend";
import { renderRich } from "./richtext";
import { URL_RE, splitTrailing } from "./links";
import { LinkUnfurl } from "./LinkUnfurl";
import { toast } from "./toast";
import { isGrouped, canEditRow } from "./chatGrouping";
import { initials } from "./util";
import { Avatar } from "./Avatar";
import { IcPin, IcReply } from "../panel/icons";
import { parseCall } from "./chatUtils";
import { CallCard } from "./ChatBits";
import { chatTimeLabel, chatTimeTitle } from "./chatTime";
import { chatMessageLink } from "./chatLink";
import { onEditRequest } from "./chatEditBus";
import { mentionsUser } from "./mentionNames";
import { MessageActions } from "./MessageActions";
import { MessageSendState } from "./MessageSendState";
import { MessageAttachments } from "./MessageAttachments";
import { ForwardedHeader } from "./ForwardedHeader";
import { ReactionChips } from "./ReactionChips";

const MAX_EDIT_HEIGHT = 200;
const fit = (el: HTMLTextAreaElement) => { el.style.height = "auto"; el.style.height = Math.min(el.scrollHeight, MAX_EDIT_HEIGHT) + "px"; };

export function MessageRow({ m, prev, locale, mine, canManage, highlighted, meId, memberNames, onReact, onEdit, onDelete, onMarkUnread, onForward, onSave, onExtractTasks, onOpenThread, onOpenProfile, onRetry, onDiscard }: {
  m: ChatMessage; prev?: ChatMessage; locale: string; mine: boolean; canManage?: boolean; highlighted?: boolean;
  /** The signed-in user's id (for "mentions me" and "my reaction"); known member names sorted longest first. */
  meId?: string; memberNames?: string[];
  onReact: (mid: string, emoji: string, mine: boolean) => void | Promise<unknown>; onEdit: (body: string) => void | Promise<unknown>; onDelete: () => void | Promise<unknown>;
  onMarkUnread?: () => void; onForward?: () => void; onSave?: () => void; onExtractTasks?: () => void;
  onOpenThread?: (m: ChatMessage) => void; onOpenProfile?: () => void;
  onRetry?: (m: ChatMessage) => void; onDiscard?: (m: ChatMessage) => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.body);
  const [confirmDel, setConfirmDel] = useState(false);
  const [busy, setBusy] = useState(false);
  // Optimistic layer over the server's `pinned`; dropped as soon as the payload catches up.
  const [pinOverride, setPinOverride] = useState<boolean | null>(null);
  const editRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setPinOverride(null), [m.pinned]);
  const pinned = pinOverride ?? m.pinned ?? false;
  const sending = !!m.pending && !m.failed;
  const unsent = !!m.pending || !!m.failed;
  const editable = canEditRow(m, mine) && !unsent;
  // Size the edit box to its content when it opens, so a multi-line message is not squeezed into one row.
  useLayoutEffect(() => { if (editing && editRef.current) fit(editRef.current); }, [editing]);
  const startEdit = () => { setDraft(m.body); setEditing(true); };
  // ArrowUp in the composer asks the latest own message to open its edit box.
  useEffect(() => onEditRequest((id) => { if (id === m.id && editable && !m.deleted) startEdit(); }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [m.id, m.body, editable, m.deleted]);
  const call = m.deleted ? null : parseCall(m.body);
  // Same detection the renderer uses (links.ts), so what is linked and what is previewed can never
  // disagree again -- they used to keep separate regexes and drifted apart.
  const firstUrl = !m.deleted && !call ? (splitTrailing(m.body.match(URL_RE)?.[0] ?? "")[0] || null) : null;
  const grouped = isGrouped(m, prev);

  // Failures are never silent: the action is awaited and a translated toast says which one failed.
  const attempt = async (fn: () => void | Promise<unknown>, errKey: string): Promise<boolean> => {
    // A refusal with a code (too long, archived, not a member) says why; anything else, what failed.
    try { await fn(); return true; } catch (e) { toast(e instanceof ApiError && e.code ? e.message : t(errKey)); return false; }
  };
  const saveEdit = async () => {
    const body = draft.trim();
    if (!body || busy) return;
    if (body === m.body) { setEditing(false); return; }
    setBusy(true);
    const ok = await attempt(() => onEdit(body), "chat.row.editFailed");
    setBusy(false);
    if (ok) setEditing(false); // on failure the box stays open with the text
  };
  const doDelete = async () => {
    setBusy(true);
    const ok = await attempt(() => onDelete(), "chat.row.deleteFailed");
    setBusy(false);
    if (ok) setConfirmDel(false);
  };
  const react = (emoji: string, wasMine: boolean) => void attempt(() => onReact(m.id, emoji, wasMine), "chat.row.reactFailed");
  const togglePin = async () => {
    const next = !pinned;
    if (await attempt(() => backend.chatPin(m.id, next), "chat.row.pinFailed")) { setPinOverride(next); toast(t(next ? "chat.pinned" : "chat.row.unpinned")); }
  };
  const remindAt = async (d: Date) => {
    if (await attempt(() => backend.chatRemind(m.id, d.toISOString()), "chat.row.remindFailed")) toast(t("chat.reminderSet"));
  };
  const copyLink = async () => {
    if (await attempt(() => navigator.clipboard.writeText(chatMessageLink(m.channel_id, m.id)), "chat.row.linkCopyFailed")) toast(t("chat.row.linkCopied"));
  };

  const cls = "msg" + (grouped ? " grouped" : "") + (pinned ? " pinned" : "") + (highlighted ? " flash" : "")
    + (mentionsUser(m, meId) ? " mentions-me" : "") + (sending ? " pending" : "") + (m.failed ? " failed" : "");
  const time = chatTimeLabel(m.created_at, locale);

  return (
    <div className={cls} data-mid={m.id}>
      {grouped ? <span className="msg-gutter"><span className="tm-hover" title={chatTimeTitle(m.created_at, locale)}>{time}</span></span> : m.bot_name ? <span className="av bot-av">{initials(m.bot_name)}</span> : <Avatar name={m.author} email={m.author_email} userId={m.user_id} size={36} className="clickable" onClick={onOpenProfile} />}
      <div className="msg-body">
        {!grouped && <div className="msg-h">{m.bot_name ? <b className="author-name">{m.bot_name} <span className="bot-badge">{t("chat.appBadge")}</span></b> : <b className="author-name" onClick={onOpenProfile}>{m.author}</b>}<time className="tm" dateTime={m.created_at} title={chatTimeTitle(m.created_at, locale)}>{time}</time>{pinned && <span className="pin-mark" title={t("chat.row.pinnedMark")} aria-label={t("chat.row.pinnedMark")}><IcPin size={12} /></span>}</div>}
        {!m.deleted && m.forwarded_from && <ForwardedHeader from={m.forwarded_from} />}
        {m.deleted ? <div className="msg-txt deleted">{t("chat.deleted")}</div>
          : call ? <CallCard call={call} author={m.author} />
          : editing ? (
            <div className="msg-edit">
              {/* textarea (not input): messages have markdown/multiline content. Enter saves, Shift+Enter breaks the line. */}
              <textarea ref={editRef} autoFocus rows={1} value={draft} disabled={busy}
                onChange={(e) => { setDraft(e.target.value); fit(e.target); }}
                onKeyDown={(e) => {
                  // Enter that confirms an IME candidate (CJK, etc.) must not submit the message.
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void saveEdit(); }
                  if (e.key === "Escape") setEditing(false);
                }} />
              <button className="chipbtn" disabled={busy} onClick={() => void saveEdit()}>{t("chat.save")}</button>
            </div>
          ) : m.body ? <div className="msg-txt">{renderRich(m.body, memberNames)}{m.edited_at && <span className="edited"> ({t("chat.edited")})</span>}</div> : null}

        {unsent && <MessageSendState failed={!!m.failed} onRetry={() => onRetry?.(m)} onDiscard={() => onDiscard?.(m)} />}

        {confirmDel && (
          /* Inline confirmation (the project does not use native dialogs). */
          <div className="chan-arch-confirm" role="alertdialog" onKeyDown={(e) => { if (e.key === "Escape") setConfirmDel(false); }}>
            <span>{t("chat.row.deleteConfirm")}</span>
            <button className="chipbtn" autoFocus disabled={busy} onClick={() => setConfirmDel(false)}>{t("common.cancel")}</button>
            <button className="chipbtn danger" disabled={busy} onClick={() => void doDelete()}>{t("chat.row.deleteDo")}</button>
          </div>
        )}

        {firstUrl && !editing && <LinkUnfurl url={firstUrl} />}
        {!m.deleted && m.attachments?.length > 0 && <MessageAttachments attachments={m.attachments} locale={locale} />}
        {!m.deleted && m.reactions?.length > 0 && <ReactionChips reactions={m.reactions} myId={meId} onToggle={react} />}
        {onOpenThread && m.reply_count > 0 && (
          <button className="thread-chip" onClick={() => onOpenThread(m)}>
            <IcReply size={13} /> {t("chat.replies", { count: m.reply_count })}
          </button>
        )}
      </div>
      {!m.deleted && !call && !unsent && (
        <MessageActions m={m} pinned={pinned} canEdit={editable} canDelete={mine || !!canManage}
          onReact={(e) => react(e, false)} onReply={onOpenThread && (() => onOpenThread(m))} onForward={onForward} onSave={onSave}
          onTogglePin={() => void togglePin()} onEdit={startEdit} onDelete={() => setConfirmDel(true)}
          onCopyLink={() => void copyLink()} onMarkUnread={onMarkUnread} onExtractTasks={onExtractTasks} onRemind={(d) => void remindAt(d)} />
      )}
    </div>
  );
}
