import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MailService } from "../jmap/mail";
import type { EmailAddress, ReplyRef, UploadedBlob } from "../jmap/types";
import { backend, contactsApi, settingsApi } from "./backend";
import { publicUrl } from "../apiBase";
import { useFileDrop } from "./useFileDrop";
import { RecipientField } from "./RecipientField";
import { ComposePrompt } from "./ComposePrompt";
import { ComposeToolbar } from "./ComposeToolbar";
import { ComposeAttachments } from "./ComposeAttachments";
import { ComposeTemplates } from "./ComposeTemplates";
import { SerialDraft } from "./draftQueue";
import { composeErrorText } from "./composeErrors";
import { isValidAddress } from "./recipients";
import { loadRuleSet, outboundBcc } from "./rules";
import { SCRIPT_NAME } from "../jmap/sieve";
import { toast, toastAction } from "./toast";
import { useDisabledApps } from "./AdminView";
import { IcPaperclip, IcX, IcMaximize, IcRestoreWin, IcChevron, IcSend } from "../panel/icons";
import { ScheduleMenu, fmtWhen } from "./ComposeSchedule";
import { AICompose } from "./ComposeAI";
import { useComposeFrom } from "./useComposeFrom";
import { useComposeAttachments } from "./useComposeAttachments";
import { useInlineImages } from "./useInlineImages";
import { useDockOffset } from "./useDockOffset";
import { EmojiPicker } from "./EmojiPicker";
import { sanitize, sanitizeRich } from "./mailHtml";
import { bigLinksHtml, bigLinksText, escapeHtml, referencedCids, safeLinkUrl, textToHtml, toSendHtml } from "./composeHtml";
import "./compose.css";

const parseList = (s?: string) => (s ?? "").split(",").map((e) => e.trim()).filter(Boolean);
const AUTOSAVE_MS = 2000;

// What opens a composer: a new message, a reply/forward (from = the address it goes out from,
// names = display names of the recipients, by lowercase address) or a reopened draft.
export type ComposeInit = {
  to?: string; cc?: string; bcc?: string; from?: string; names?: Record<string, string>;
  subject?: string; body?: string; bodyHtml?: string; draftId?: string; attachFiles?: File[]; attachments?: UploadedBlob[];
} & ReplyRef;

const UNDO_MS = 5000; // "undo send" window.
// Forgotten attachment warning: the body or subject mentions an attachment (pt/en) but nothing is attached.
const ATTACH_RE = /\b(anexo|anexos|anexad[oa]s?|anexei|anexad|em anexo|segue anexo|attach|attached|attachment|attachments|enclosed)\b/i;
const publicLink = (token: string) => publicUrl(`/api/public/files/${token}/download`);

// Composer: recipients with autocomplete, Cc/Bcc, rich-text editor, attachments, "Write with AI",
// templates, scheduled send and draft autosave.
export function Compose({ service, from, onClose, initial, dockIndex = 0 }: {
  service: MailService;
  from: string;
  onClose: () => void;
  initial?: ComposeInit;
  dockIndex?: number; // position in the window stack (0 = rightmost)
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [to, setTo] = useState<string[]>(parseList(initial?.to));
  const [cc, setCc] = useState<string[]>(parseList(initial?.cc));
  const [bcc, setBcc] = useState<string[]>(parseList(initial?.bcc));
  const [pendingTo, setPendingTo] = useState(""); // typed in To but not yet a chip
  const [showCc, setShowCc] = useState<boolean>(!!initial?.cc || !!initial?.bcc);
  const [subject, setSubject] = useState(initial?.subject ?? "");
  const filesOff = useDisabledApps().includes("files");
  const [aiOpen, setAiOpen] = useState(false);
  // Every operation on the draft (autosave, manual save, send, save on close) goes through this
  // queue, one at a time, each using the id the previous one produced.
  const [drafts] = useState(() => new SerialDraft(initial?.draftId));
  const [rev, setRev] = useState(0); // bumped by every edit, so body edits also re-arm the autosave
  const [names, setNames] = useState<Record<string, string>>(initial?.names ?? {});
  const [linkAsk, setLinkAsk] = useState(false);
  const [attachAsk, setAttachAsk] = useState<{ sendAt?: Date } | null>(null);
  const [maxed, setMaxed] = useState(false);
  const [min, setMin] = useState(false);
  const [err, setErr] = useState("");
  const [schedOpen, setSchedOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [emojiAnchor, setEmojiAnchor] = useState<DOMRect | null>(null);
  const editor = useRef<HTMLDivElement>(null);
  const fileIn = useRef<HTMLInputElement>(null);
  const imgIn = useRef<HTMLInputElement>(null);
  const savedRange = useRef<Range | null>(null);
  const dirty = useRef(false);
  const finished = useRef(false); // sent or closing: nothing may save a draft any more
  const markDirty = () => { dirty.current = true; setRev((n) => n + 1); };

  const contacts = useQuery({ queryKey: ["contacts"], queryFn: () => contactsApi.list(), retry: false });
  const contactGroups = useQuery({ queryKey: ["contact-groups"], queryFn: () => contactsApi.groups(), retry: false });
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => settingsApi.get(), retry: false });
  const limits = useQuery({ queryKey: ["file-limits"], queryFn: () => backend.fileLimits(), retry: false, staleTime: Infinity });
  // Outbound rules (same cache as RulesView): evaluated on send to apply automatic Bcc.
  const rulesQ = useQuery({
    queryKey: ["sieve"],
    queryFn: () => loadRuleSet(service.rules(), SCRIPT_NAME),
    retry: false,
  });
  const att = useComposeAttachments({
    service, initial: initial?.attachments, filesOff, maxUploadBytes: limits.data?.max_upload_bytes, markDirty,
  });
  const inline = useInlineImages({ editor, service, uploadInline: att.uploadInline });
  const { over: dropOver, handlers: dropHandlers } = useFileDrop((files) => void att.addFiles(files));
  const { fromAddr, setFromAddr, fromOptions, fromName } = useComposeFrom(service, from, initial?.from);
  const dockOffset = useDockOffset(dockIndex);

  // Recipients keep their display name: the one carried from the original message, else the contact's.
  const toAddrs = (list: string[]): EmailAddress[] => list.map((email) => {
    const k = email.toLowerCase();
    const name = names[k] || (contacts.data ?? []).find((c) => (c.email ?? "").toLowerCase() === k)?.name?.trim();
    return name ? { email, name } : { email };
  });
  const mergeNames = (n: Record<string, string>) => setNames((prev) => ({ ...n, ...prev }));

  // Insert template: fills in the subject if empty and prepends the sanitized body.
  const insertTemplate = (tpl: { subject: string; body_html: string }) => {
    if (!subject.trim() && tpl.subject) setSubject(tpl.subject);
    if (editor.current) editor.current.innerHTML = sanitize(tpl.body_html).html + (editor.current.innerHTML || "");
    markDirty();
  };

  // Initial editor content: the body that came in (reply/draft, HTML kept when there is one) and,
  // only for a new message with the signature enabled, the signature after the "-- " separator.
  const sig = settings.data?.email;
  const startBodyHtml = () => {
    if (initial?.bodyHtml) return sanitize(initial.bodyHtml).html;
    const base = initial?.body ?? "";
    const baseHtml = base ? textToHtml(base) : "";
    if (base || initial?.draftId || !sig?.signature || sig.signatureOn === false) return baseHtml;
    return `<br><br>-- <br>${sanitizeRich(sig.signature)}`;
  };
  const sigApplied = useRef(false);
  const startHtml = useRef(""); // editor content as first rendered, to tell "untouched" from "written"
  useEffect(() => {
    if (sigApplied.current || settings.isLoading) return;
    sigApplied.current = true;
    if (editor.current && !editor.current.innerHTML.trim()) editor.current.innerHTML = startBodyHtml();
    startHtml.current = editor.current?.innerHTML ?? "";
    // Inline images: show the ones already on the server, upload the embedded (data:) ones.
    void inline.showCids(initial?.attachments ?? [])
      .then(() => inline.embedDataImages())
      .then(() => { if (!dirty.current) startHtml.current = editor.current?.innerHTML ?? ""; });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.isLoading]);

  const bigLinks = () => att.bigAtts.map((b) => ({ name: b.name, size: b.size, url: publicLink(b.token) }));
  const buildDraft = () => {
    const html = toSendHtml(editor.current?.innerHTML ?? "");
    const cids = referencedCids(html);
    const header = t("webmail.compose.bigAttHeader");
    const text = (editor.current?.innerText ?? "") + bigLinksText(header, bigLinks(), i18n.language);
    return {
      from: (() => { const name = fromName(fromAddr); return name ? { email: fromAddr, name } : { email: fromAddr }; })(),
      to: toAddrs(to),
      cc: cc.length ? toAddrs(cc) : undefined,
      bcc: bcc.length ? toAddrs(bcc) : undefined,
      subject,
      textBody: text.endsWith("\n") ? text : text + "\n",
      htmlBody: `<div>${html}${bigLinksHtml(header, bigLinks(), i18n.language)}</div>`,
      // Inline images go only while the body still shows them.
      attachments: att.atts.filter((a) => !a.cid || cids.has(a.cid)),
      inReplyTo: initial?.inReplyTo, references: initial?.references,
    };
  };

  // The save always builds the draft from the latest render, however long it waited in the queue.
  const buildRef = useRef(buildDraft);
  buildRef.current = buildDraft;

  const hasContent = () => to.length > 0 || cc.length > 0 || bcc.length > 0 || subject.trim() !== ""
    || att.atts.some((a) => !a.cid) || att.bigAtts.length > 0
    || (editor.current?.innerText.trim() !== "" && editor.current?.innerHTML !== startHtml.current);

  // Saves the draft through the queue. Marks it clean first so edits made while it runs re-dirty it;
  // a failure restores the flag so the next attempt retries.
  const persistDraft = () => {
    dirty.current = false;
    return drafts.enqueue((id) => service.saveDraft(buildRef.current(), id), (newId) => newId)
      .catch((e) => { dirty.current = true; throw e; });
  };

  const saveDraft = useMutation({
    mutationFn: persistDraft,
    onSuccess: () => toast(t("webmail.compose.draftSaved")),
    onError: (e) => setErr(composeErrorText(t, e)),
  });

  // Autosave 2 s after the last edit. Never creates a draft for a composer left untouched.
  useEffect(() => {
    if (!dirty.current || sending || finished.current) return;
    const id = setTimeout(() => {
      if (!hasContent()) return;
      persistDraft().catch((e) => console.error("draft autosave failed:", e));
    }, AUTOSAVE_MS);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev, to, cc, bcc, subject, att.atts, att.bigAtts, sending]);

  // Closing with unsaved changes saves first and stays open if that fails; a second click on
  // close then discards on purpose.
  const closeFailed = useRef(false);
  const handleClose = async () => {
    if (sending || finished.current || closeFailed.current || !dirty.current || !hasContent()) { finished.current = true; onClose(); return; }
    finished.current = true; // stops the autosave timer from racing this save
    try {
      await persistDraft();
      toast(t("webmail.compose.draftSaved"));
      onClose();
    } catch (e) {
      finished.current = false; closeFailed.current = true;
      setErr(`${composeErrorText(t, e)} ${t("webmail.compose.closeUnsaved")}`);
    }
  };
  // Tab hidden or page leaving: flush an unsaved draft (best effort, silent).
  const flushRef = useRef<() => void>(() => {});
  flushRef.current = () => { if (dirty.current && !finished.current && !sending && hasContent()) persistDraft().catch(() => {}); };
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === "hidden") flushRef.current(); };
    const onPageHide = () => flushRef.current();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => { document.removeEventListener("visibilitychange", onHide); window.removeEventListener("pagehide", onPageHide); };
  }, []);

  // Shares the large attachments with recipients of the same organization (external ones only get the link).
  const shareBigWithOrg = () => {
    const emails = [...to, ...cc, ...bcc];
    if (!att.bigAtts.length || !emails.length) return;
    for (const b of att.bigAtts) backend.shareRecipients(b.fileId, emails).catch(() => { /* best-effort */ });
  };

  // Send through the server outbox: undo-send (now + UNDO_MS) or scheduled (sendAt).
  function doSend(sendAt?: Date, attachConfirmed = false) {
    setErr("");
    setAttachAsk(null);
    if (!to.length || att.pendingBig.length || att.uploading) return;
    const badRcpt = [...to, ...cc, ...bcc].find((e) => !isValidAddress(e));
    if (badRcpt) { setErr(t("webmail.compose.invalidRecipient", { address: badRcpt })); return; }
    const hasAtt = att.atts.some((a) => !a.cid) || att.bigAtts.length > 0;
    if (!hasAtt && !attachConfirmed && ATTACH_RE.test(`${subject} ${editor.current?.innerText ?? ""}`)) {
      setAttachAsk({ sendAt });
      return;
    }
    const draft = buildDraft();
    const extraBcc = outboundBcc(rulesQ.data?.rules ?? [], {
      to: to.join(", "), cc: cc.join(", "), subject, body: editor.current?.innerText ?? "",
    });
    if (extraBcc.length) draft.bcc = toAddrs([...new Set([...bcc, ...extraBcc])]);
    dirty.current = false;
    setSending(true);
    // Queued behind any pending save, so it replaces the draft that save produced.
    drafts.enqueue((id) => service.prepareOutbox(draft, id), (prep) => prep.emailId)
      .then((prep) => backend.outboxCreate({
        email_id: prep.emailId, identity_id: prep.identityId, from: prep.from, rcpts: prep.rcpts,
        subject, ...(sendAt ? { send_at: sendAt.toISOString() } : { undo_ms: UNDO_MS }),
      }))
      .then(({ id }) => {
        void qc.invalidateQueries({ queryKey: ["identities"] }); // an identity may have just been created for this From
        shareBigWithOrg();
        const rcpts = [...to, ...cc, ...bcc];
        if (rcpts.length) void contactsApi.seen(rcpts).then(() => qc.invalidateQueries({ queryKey: ["contacts"] })).catch(() => {});
        if (sendAt) {
          toast(t("webmail.compose.scheduledFor", { when: fmtWhen(sendAt, i18n.language) }));
        } else {
          toastAction(t("webmail.compose.sending"), t("webmail.compose.undo"), () => {
            backend.outboxCancel(id).then(() => toast(t("webmail.compose.undone")))
              .catch(() => toast(t("webmail.compose.undoTooLate")));
          }, UNDO_MS);
        }
        finished.current = true;
        onClose();
      })
      .catch((e) => {
        setSending(false); dirty.current = true;
        setErr(composeErrorText(t, e));
      });
  }

  // Files already prepared when opening the composer (e.g. the .vcf from "send contact"). Runs once.
  const preAttached = useRef(false);
  useEffect(() => {
    const files = initial?.attachFiles;
    if (preAttached.current || !files?.length) return;
    preAttached.current = true;
    void att.addFiles(files);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cursor position kept while a picker or prompt has the focus; null when it was not in the editor.
  const saveSelection = () => {
    const sel = window.getSelection();
    savedRange.current = sel && sel.rangeCount && editor.current?.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
  };
  const restoreSelection = () => {
    editor.current?.focus();
    const sel = window.getSelection();
    if (savedRange.current && sel) { sel.removeAllRanges(); sel.addRange(savedRange.current); }
  };
  const format = (cmd: string, val?: string) => { document.execCommand(cmd, false, val); editor.current?.focus(); markDirty(); };

  // Insert link: wraps the selection (or inserts the address itself) in an <a>.
  const insertLink = (raw: string) => {
    const url = safeLinkUrl(raw);
    if (!url) { toast(t("webmail.compose.linkInvalid")); return; }
    setLinkAsk(false);
    restoreSelection();
    const sel = window.getSelection();
    if (sel && sel.toString()) document.execCommand("createLink", false, url);
    else document.execCommand("insertHTML", false, `<a href="${escapeHtml(url)}">${escapeHtml(raw.trim())}</a>`);
    markDirty();
  };
  const onImageFile = (files: FileList | null) => {
    const f = files?.[0];
    if (f) void inline.insertImage(f, restoreSelection).then((ok) => { if (ok) markDirty(); });
  };
  const pickEmoji = (ch: string) => { restoreSelection(); document.execCommand("insertText", false, ch); markDirty(); };
  // AI text goes where the cursor was, or above the quoted message and the signature.
  const insertAiText = (text: string) => {
    const html = textToHtml(text);
    if (savedRange.current) { restoreSelection(); document.execCommand("insertHTML", false, html); }
    else if (editor.current) editor.current.innerHTML = html + editor.current.innerHTML;
    markDirty();
    setAiOpen(false);
  };

  const dockStyle = maxed || dockOffset === undefined ? undefined : { insetInlineEnd: dockOffset };
  const sendBlocked = sending || (!to.length && !pendingTo.trim()) || att.uploading > 0 || att.pendingBig.length > 0;
  return (
    <div className="cmp-bg open">
      {/* Files dropped anywhere on the window are attached (not only over the body). */}
      <div className={"cmp" + (maxed ? " maxed" : "") + (min ? " min" : "")} style={dockStyle} {...dropHandlers}>
        {dropOver && !min && (
          <div className="drop-overlay"><div className="drop-card"><IcPaperclip size={22} /> {t("webmail.compose.dropHere")}</div></div>
        )}
        <header
          onClick={(e) => { if (min && !(e.target as HTMLElement).closest(".cmp-hdr-actions")) setMin(false); }}
          onDoubleClick={() => { if (!min) setMaxed((v) => !v); }}>
          <span className="cmp-title">{t("webmail.compose.title")}</span>
          <div className="cmp-hdr-actions">
            <button className="ib" title={min ? t("webmail.compose.expand") : t("webmail.compose.minimize")} onClick={() => setMin((v) => !v)}>{min ? "▢" : "—"}</button>
            <button className="ib" title={maxed ? t("webmail.compose.restore") : t("webmail.compose.maximize")}
              onClick={() => { if (min) { setMin(false); setMaxed(true); } else { setMaxed((v) => !v); } }}>
              {maxed ? <IcRestoreWin size={15} /> : <IcMaximize size={15} />}
            </button>
            <button className="ib" title={t("webmail.compose.close")} onClick={() => void handleClose()}><IcX size={15} /></button>
          </div>
        </header>

        {fromOptions.length > 1 && (
          <div className="rcpt from-row">
            <label>{t("webmail.compose.from")}</label>
            <select value={fromAddr} onChange={(e) => { markDirty(); setFromAddr(e.target.value); }}>
              {fromOptions.map((o) => <option key={o.email} value={o.email}>{o.label}</option>)}
            </select>
          </div>
        )}
        <RecipientField label={t("webmail.compose.to")} value={to} onChange={(v) => { markDirty(); setTo(v); }} onNames={mergeNames}
          onPending={setPendingTo} contacts={contacts.data ?? []} groups={contactGroups.data ?? []} autoFocus />
        {showCc
          ? <>
              <RecipientField label={t("webmail.compose.cc")} value={cc} onChange={(v) => { markDirty(); setCc(v); }} onNames={mergeNames} contacts={contacts.data ?? []} groups={contactGroups.data ?? []} />
              <RecipientField label={t("webmail.compose.bcc")} value={bcc} onChange={(v) => { markDirty(); setBcc(v); }} onNames={mergeNames} contacts={contacts.data ?? []} groups={contactGroups.data ?? []} />
            </>
          : <button className="cc-toggle" onClick={() => setShowCc(true)}>{t("webmail.compose.addCc")}</button>}

        <div className="f"><label>{t("webmail.compose.subject")}</label>
          <input value={subject} onChange={(e) => { markDirty(); setSubject(e.target.value); }} placeholder={t("webmail.compose.subject")} /></div>

        <ComposeToolbar aiOpen={aiOpen} saveSelection={saveSelection} onFormat={format}
          onColor={(c) => { restoreSelection(); document.execCommand("foreColor", false, c); markDirty(); }}
          onLink={() => setLinkAsk(true)} onImage={() => imgIn.current?.click()}
          onEmoji={(r) => setEmojiAnchor((a) => (a ? null : r))} onAttach={() => fileIn.current?.click()}
          onAI={() => setAiOpen((v) => !v)} />

        {linkAsk && (
          <ComposePrompt label={t("webmail.compose.linkPrompt")} initial="https://" confirmLabel={t("webmail.compose.insertLink")}
            onConfirm={insertLink} onCancel={() => { setLinkAsk(false); restoreSelection(); }} />
        )}
        {emojiAnchor && <EmojiPicker anchor={emojiAnchor} onPick={pickEmoji} onClose={() => setEmojiAnchor(null)} />}
        <input ref={imgIn} type="file" accept="image/*" hidden onChange={(e) => { onImageFile(e.target.files); e.target.value = ""; }} />

        {aiOpen && <AICompose onUse={insertAiText} onClose={() => setAiOpen(false)} />}

        <div className="editor" ref={editor} contentEditable suppressContentEditableWarning
          onInput={markDirty} data-ph={t("webmail.compose.body")} />

        <input ref={fileIn} type="file" multiple hidden onChange={(e) => { void att.addFiles(e.target.files); e.target.value = ""; }} />
        <ComposeAttachments atts={att.atts} bigAtts={att.bigAtts} pendingBig={att.pendingBig} uploading={att.uploading}
          onRemove={att.removeAtt} onRemoveBig={att.removeBig} onConfirmBig={() => void att.confirmBig()} onCancelBig={att.cancelBig} />

        {attachAsk && (
          // Forgotten attachment: confirm inline instead of a native dialog.
          <div className="bigask">
            <div className="bigask-txt"><p>{t("webmail.compose.attachWarn")}</p></div>
            <div className="bigask-actions">
              <button className="chipbtn" onClick={() => setAttachAsk(null)}>{t("common.cancel")}</button>
              <button className="send" onClick={() => doSend(attachAsk.sendAt, true)}>{t("webmail.compose.send")}</button>
            </div>
          </div>
        )}

        <footer>
          <div className="send-split">
            <button className="send" disabled={sendBlocked} onClick={() => doSend()}>
              {sending ? "…" : <><IcSend size={15} /> {t("webmail.compose.send")}</>}
            </button>
            <button className="send send-more" disabled={sendBlocked}
              title={t("webmail.compose.scheduleSend")} onClick={() => setSchedOpen((v) => !v)}>
              <IcChevron size={14} />
            </button>
            {schedOpen && (
              <ScheduleMenu onPick={(d) => { setSchedOpen(false); doSend(d); }} onClose={() => setSchedOpen(false)} />
            )}
          </div>
          <button className="chipbtn" disabled={saveDraft.isPending} onClick={() => saveDraft.mutate()}>{t("webmail.compose.saveDraft")}</button>
          <ComposeTemplates onInsert={insertTemplate}
            current={() => ({ subject, body_html: toSendHtml(editor.current?.innerHTML ?? "") })} />
          {err && <span className="err">{err}</span>}
        </footer>
      </div>
    </div>
  );
}
