import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import type { MailService } from "../jmap/mail";
import type { EmailAttachment, UploadedBlob } from "../jmap/types";
import type { ComposeInit } from "./Compose";
import { addressNames, canReplyAll, joinEmails, ownAddresses, replyFrom, replyRecipients } from "./replyAddressing";
import { forwardSubject, replySubject } from "./mailSubject";
import { backend, settingsApi } from "./backend";
import { toast } from "./toast";
import { AiThinking } from "./Spinner";
import { LabelChips } from "./MailLabels";
import { labelKeyword } from "./backend";
import { displayName, fullDateTime } from "./util";
import { IcReply, IcReplyAll, IcForward, IcSparkle, IcColumns, IcCalendar, IcShield, IcFolder, IcTrash, IcMail, IcChevron, IcArchive, IcCheck } from "../panel/icons";
import { TagIcon } from "./MailLabels";
import { replyTarget } from "../jmap/mailThread";
import { MessageItem, fmtAddrs, htmlToText } from "./MailMessageItem";
import { QueryError } from "./QueryError";
import { useMenuDismiss } from "./useMenuDismiss";

// Summaries were once cached in localStorage under this prefix; they are removed so no summary
// outlives the session on a shared browser.
try {
  for (const k of Object.keys(localStorage)) if (k.startsWith("mailin.sum.")) localStorage.removeItem(k);
} catch { /* storage unavailable */ }

// Email reader with real AI: summary (backend.summarize) and actions that open the AI/task/event flows.
// Loads the ENTIRE CONVERSATION (same threadId): the most recent message stays open, earlier ones
// collapse into a single line — clicking expands them. The actions (reply, forward…) act on the most recent.
export function MailReader({
  service, emailId, locale, me, isSpam, onReply, onDraftAI, onExtractTasks, onSchedule, spamAction,
  moveTargets, onMove, onArchive, onSnooze, onTrash, onMarkUnread, onOpenAttachment,
}: {
  service: MailService;
  emailId: string | null;
  locale: string;
  me: string;
  isSpam?: boolean;
  onReply: (draft: ComposeInit) => void;
  onDraftAI: (original: string, reply: ComposeInit) => void;
  onExtractTasks: (subject: string, body: string) => void;
  onSchedule: (subject: string) => void;
  spamAction?: { label: string; junk: boolean; run: () => void };
  moveTargets: { id: string; label: string }[];
  onMove: (mailboxId: string) => void;
  onArchive?: () => void; // 1-click archive (undefined = not applicable in this folder)
  onSnooze?: (wake: Date) => void; // snooze (undefined = not applicable in this folder)
  onTrash: () => void;
  onMarkUnread: () => void;
  onOpenAttachment: (a: EmailAttachment) => void;
}) {
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [wantSummary, setWantSummary] = useState(false); // summary is on-demand (button), not automatic
  // Gmail-style action bar: only the essentials on display, the rest in a ⋯ menu. `replyOpen` is
  // the Reply button's menu (reply all / forward / AI); `moreOpen`/`moreView` is the ⋯ with
  // sub-levels (move, labels) iOS-style.
  const [replyOpen, setReplyOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [moreView, setMoreView] = useState<"root" | "move" | "labels">("root");
  const labelsQ = useQuery({ queryKey: ["labels"], queryFn: () => backend.labels(), retry: false });
  const { t } = useTranslation();
  const thread = useQuery({ queryKey: ["thread", emailId], queryFn: () => service.getThread(emailId!), enabled: !!emailId, retry: false });
  // Touch screens have no mouseleave: the menus also close on an outside press or Escape.
  const replyRef = useMenuDismiss<HTMLDivElement>(replyOpen, () => setReplyOpen(false));
  const snoozeRef = useMenuDismiss<HTMLDivElement>(snoozeOpen, () => setSnoozeOpen(false));
  const moreRef = useMenuDismiss<HTMLDivElement>(moreOpen, () => { setMoreOpen(false); setMoreView("root"); });
  // The person's own addresses (primary + aliases): replies go out from the one that received the
  // message and never copy any of them back in.
  const myAddr = useQuery({ queryKey: ["my-addresses"], queryFn: () => backend.myAddresses(), retry: false, staleTime: 300000 });
  const mine = ownAddresses(me, [myAddr.data?.primary ?? "", ...(myAddr.data?.aliases ?? [])]);

  const msgs = thread.data ?? [];
  // Opening a conversation expands only its most recent message. A message arriving while it is
  // open is expanded too, and the messages the person already expanded stay open.
  const lastId = msgs.length ? msgs[msgs.length - 1].id : null;
  const expandedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!lastId) return;
    if (expandedFor.current !== emailId) { expandedFor.current = emailId; setExpanded(new Set([lastId])); return; }
    setExpanded((s) => (s.has(lastId) ? s : new Set([...s, lastId])));
  }, [emailId, lastId]);
  // Switching emails hides the summary again (it's on-demand per email).
  useEffect(() => { setWantSummary(false); }, [emailId]);
  // Keyboard shortcuts (e archives the open conversation, # deletes it) live in useMailKeyboardNav:
  // a single handler per key.
  const toggle = (id: string) => setExpanded((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  // Actions act on the most recent message of the conversation that is not a draft (like Gmail).
  const m = replyTarget(msgs);
  // Readable text of the body (for AI, reply quoting, and forwarding). In an HTML-only email,
  // textBody points to the HTML part — there we extract the text from the tags, otherwise the AI
  // would see raw HTML.
  const bodyPart = m?.textBody?.[0];
  const rawBody = bodyPart ? m.bodyValues[bodyPart.partId]?.value ?? "" : (m?.preview ?? "");
  const body = bodyPart?.type === "text/html" ? htmlToText(rawBody) : rawBody;

  // Config: AI summarization can be turned off in Settings (settings.email.aiSummary). Never runs
  // on SPAM — no AI is spent and no suspicious content is sent to the model.
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => settingsApi.get(), retry: false });
  const aiSummaryOn = settings.data?.email?.aiSummary !== false && !isSpam; // default on

  // AI summary (best-effort). Content is immutable per id, so it never goes stale; it is kept in
  // memory only (the query cache) and never written to browser storage.
  const summary = useQuery({
    queryKey: ["summary", m?.id],
    queryFn: () => backend.summarize(m!.subject, body),
    enabled: !!m && aiSummaryOn && wantSummary,
    staleTime: Infinity,
    retry: false,
  });

  if (!emailId) return <div className="empty">{t("webmail.reader.none")}</div>;
  if (thread.isLoading) return <div className="loading">…</div>;
  if (thread.isError) return <QueryError message={t("webmail.reader.loadFailed")} onRetry={() => void thread.refetch()} />;
  // An empty conversation: the message was deleted or moved away since the list was loaded.
  if (!m) return <div className="empty">{t("webmail.reader.notFound")}</div>;

  const name = displayName(m.from);
  const sendAs = replyFrom(m, mine, me);

  const quoted = () => `\n\n${t("webmail.reader.quoteHeader", { who: name, date: fullDateTime(m.receivedAt, locale) })}\n` +
    body.split("\n").map((l) => "> " + l).join("\n");
  // Preserves the original HTML in the reply/forward (it used to only quote text). The original
  // body goes inside a <blockquote>; Compose sanitizes everything. No HTML part → undefined (falls
  // back to the text above).
  const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const origHtml = () => { const h = m.htmlBody?.[0]; return h?.type === "text/html" ? (m.bodyValues[h.partId]?.value ?? "") : ""; };
  const wrapQuote = (headerHtml: string) => {
    const oh = origHtml(); if (!oh) return undefined;
    return `<br><br><div>${headerHtml}</div><blockquote style="margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex">${oh}</blockquote>`;
  };
  const quotedHtml = () => wrapQuote(escHtml(t("webmail.reader.quoteHeader", { who: name, date: fullDateTime(m.receivedAt, locale) })));
  const fwdHtml = () => wrapQuote([
    t("webmail.reader.fwdHeader"), `${t("webmail.reader.from")}: ${fmtAddrs(m.from)}`,
    `${t("webmail.reader.to")}: ${fmtAddrs(m.to)}`, `${t("webmail.reader.date")}: ${fullDateTime(m.receivedAt, locale)}`,
    `${t("webmail.reader.subject")}: ${m.subject}`,
  ].map(escHtml).join("<br>"));

  const threadRef = { inReplyTo: m.messageId, references: [...(m.references ?? []), ...(m.messageId ?? [])] };
  const replyInit = (all: boolean): ComposeInit => {
    const r = replyRecipients(m, mine, all);
    return {
      to: joinEmails(r.to), cc: joinEmails(r.cc) || undefined, names: addressNames(r.to, r.cc),
      from: sendAs, subject: replySubject(m.subject), ...threadRef,
    };
  };
  // A reply carries only the original's inline parts (cid images) so the quoted HTML still shows
  // them; the composer drops any the body no longer references.
  const doReply = (all: boolean) => {
    const inline = replyInlineParts();
    onReply({ ...replyInit(all), body: quoted(), bodyHtml: quotedHtml(), attachments: inline.length ? inline : undefined });
  };
  // "Draft with AI": opens the assistant already with the REPLY context (recipient + "Re:"),
  // so the generated text turns into a reply instead of a new email.
  const draftAI = () => onDraftAI(body, replyInit(false));
  const toggleLabel = async (keyword: string, on: boolean) => {
    try { await service.setLabel(m.id, keyword, on); }
    catch { toast(t("webmail.actionFailed")); }
    void thread.refetch();
  };
  // A forward carries the original's attachments (blobs are reusable within the account). Inline
  // images keep their cid only when the HTML that references them is forwarded too.
  const keepCid = !!origHtml();
  const fwdAttachments: UploadedBlob[] = (m.attachments ?? []).map((a) => ({
    blobId: a.blobId, type: a.type, name: a.name || t("webmail.reader.attachment"), size: a.size,
    ...(keepCid && a.cid ? { cid: a.cid } : {}),
  }));
  const replyInlineParts = (): UploadedBlob[] => (keepCid ? fwdAttachments.filter((a) => a.cid) : []);
  const doForward = () => onReply({
    from: sendAs,
    subject: forwardSubject(m.subject),
    body: `\n\n${t("webmail.reader.fwdHeader")}\n` +
      `${t("webmail.reader.from")}: ${fmtAddrs(m.from)}\n${t("webmail.reader.to")}: ${fmtAddrs(m.to)}\n` +
      `${t("webmail.reader.date")}: ${fullDateTime(m.receivedAt, locale)}\n${t("webmail.reader.subject")}: ${m.subject}\n\n${body}`,
    bodyHtml: fwdHtml(),
    attachments: fwdAttachments.length ? fwdAttachments : undefined,
  });

  // Per-email AI actions (on-demand, NOT automatic): summarize, draft reply, extract tasks. Goes
  // in as a slot inside the most recent message (between header and body). While the summary
  // hasn't been requested, it shows only the button bar; on request, it expands into the summary card.
  const summaryNode = !aiSummaryOn ? undefined : (
    (wantSummary && (summary.isLoading || summary.data)) ? (
      <div className="ai-card">
        {summary.isLoading
          ? <AiThinking label={t("webmail.ai.summarizing")} />
          : <>
              <h4><IcSparkle size={14} /> {t("webmail.ai.summary")}</h4>
              <div className="txt">{summary.data!.summary}</div>
              <div className="ai-actions">
                <button className="chipbtn" onClick={draftAI}>{t("webmail.ai.draftReply")}</button>
                <button className="chipbtn" onClick={() => onExtractTasks(m.subject, body)}>{t("webmail.ai.extractTasks")}</button>
              </div>
            </>}
      </div>
    ) : (
      <div className="ai-bar">
        {/* AI has a single entry point — Summarize. Draft (== Reply with AI) lives in the Reply
            button's menu; Extract tasks lives in ⋯. No duplication. */}
        <button className="chipbtn" onClick={() => setWantSummary(true)}><IcSparkle size={15} /> {t("webmail.ai.summarize")}</button>
      </div>
    )
  );

  return (
    <div className="rin">
      <div className="ract">
        {/* Reply — split button: clicking replies; the ▾ opens reply all / forward / AI. */}
        <div className="split movewrap" ref={replyRef}>
          <button className="split-main" onClick={() => doReply(false)}><IcReply size={15} /> {t("webmail.reader.reply")}</button>
          <button className={"split-caret" + (replyOpen ? " on" : "")} aria-label={t("webmail.reader.replyOptions")} title={t("webmail.reader.replyOptions")} onClick={() => setReplyOpen((v) => !v)}><IcChevron size={14} className="down" /></button>
          {replyOpen && (
            <div className="move-menu" onMouseLeave={() => setReplyOpen(false)}>
              {canReplyAll(m, mine) && <button onClick={() => { setReplyOpen(false); doReply(true); }}><IcReplyAll size={15} /> {t("webmail.reader.replyAll")}</button>}
              <button onClick={() => { setReplyOpen(false); doForward(); }}><IcForward size={15} /> {t("webmail.reader.forward")}</button>
              <button onClick={() => { setReplyOpen(false); draftAI(); }}><IcSparkle size={15} /> {t("webmail.ai.replyAI")}</button>
            </div>
          )}
        </div>

        {/* Triage — 3 icons (the most used): archive, snooze, delete. */}
        {onArchive && <button className="iconbtn" title={t("webmail.archive")} onClick={onArchive}><IcArchive size={17} /></button>}
        {onSnooze && (
          <div className="movewrap" ref={snoozeRef}>
            <button className={"iconbtn" + (snoozeOpen ? " on" : "")} title={t("webmail.snooze")} onClick={() => setSnoozeOpen((v) => !v)}><IcCalendar size={17} /></button>
            {snoozeOpen && (
              <div className="move-menu" onMouseLeave={() => setSnoozeOpen(false)}>
                {snoozeOptions().map((o) => (
                  <button key={o.key} onClick={() => { setSnoozeOpen(false); onSnooze(o.when); }}>
                    <span>{t("webmail.snoozeOpts." + o.key)}</span>
                    <span className="snz-when">{o.when.toLocaleString(locale, { weekday: "short", hour: "2-digit", minute: "2-digit" })}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <button className="iconbtn danger" title={t("webmail.delete")} onClick={onTrash}><IcTrash size={17} /></button>

        <div className="grow" />

        {/* ⋯ More — everything else, with sub-menus (move, labels) iOS-style. */}
        <div className="movewrap" ref={moreRef}>
          <button className={"iconbtn more-btn" + (moreOpen ? " on" : "")} title={t("webmail.more")} aria-label={t("webmail.more")}
            onClick={() => { setMoreOpen((v) => !v); setMoreView("root"); }}>⋯</button>
          {moreOpen && (
            <div className="move-menu more-menu" onMouseLeave={() => { setMoreOpen(false); setMoreView("root"); }}>
              {moreView === "root" && <>
                <button onClick={() => { setMoreOpen(false); onExtractTasks(m.subject, body); }}><IcColumns size={15} /> {t("webmail.ai.extractTasks")}</button>
                <button onClick={() => { setMoreOpen(false); onSchedule(m.subject); }}><IcCalendar size={15} /> {t("webmail.ai.schedule")}</button>
                <div className="more-sep" />
                <button onClick={() => { setMoreOpen(false); onMarkUnread(); }}><IcMail size={15} /> {t("webmail.markUnread")}</button>
                {spamAction && <button onClick={() => { setMoreOpen(false); spamAction.run(); }}><IcShield size={15} /> {spamAction.label}</button>}
                <button onClick={() => setMoreView("move")}><IcFolder size={15} /> {t("webmail.moveTo")}<span className="more-chev">›</span></button>
                <button onClick={() => setMoreView("labels")}><TagIcon size={15} /> {t("webmail.labels.label")}<span className="more-chev">›</span></button>
              </>}
              {moreView === "move" && <>
                <button className="more-back" onClick={() => setMoreView("root")}><IcChevron size={14} className="left" /> {t("webmail.moveTo")}</button>
                {moveTargets.map((f) => (
                  <button key={f.id} onClick={() => { setMoreOpen(false); onMove(f.id); }}>{f.label}</button>
                ))}
              </>}
              {moreView === "labels" && <>
                <button className="more-back" onClick={() => setMoreView("root")}><IcChevron size={14} className="left" /> {t("webmail.labels.label")}</button>
                {(labelsQ.data ?? []).length === 0 && <div className="more-empty">{t("webmail.labels.empty")}</div>}
                {(labelsQ.data ?? []).map((l) => {
                  const on = !!m.keywords?.[labelKeyword(l.id)];
                  return (
                    <button key={l.id} onClick={() => void toggleLabel(labelKeyword(l.id), !on)}>
                      <span className="mlab-dot" style={{ background: l.color }} /> {l.name}
                      {on && <span className="lbl-check"><IcCheck size={14} /></span>}
                    </button>
                  );
                })}
              </>}
            </div>
          )}
        </div>
      </div>

      <h1 className="rsub">{m.subject || t("webmail.noSubject")}
        {msgs.length > 1 && <span className="thread-count">{msgs.length}</span>}
        <LabelChips keywords={m.keywords} />
      </h1>

      {isSpam && (
        // Gmail-style spam banner: explains why it's in Spam and lets it be marked "not spam".
        // The content below has links and images blocked (see MailBody) for security.
        <div className="spam-banner">
          <div className="spam-txt">
            <b>{t("webmail.reader.spamTitle")}</b>
            <span>{t("webmail.reader.spamWhy")}</span>
          </div>
          {spamAction && !spamAction.junk && (
            <button className="chipbtn" onClick={spamAction.run}>{spamAction.label}</button>
          )}
        </div>
      )}

      {msgs.map((msg, i) => (
        <MessageItem key={msg.id} m={msg} service={service} locale={locale} t={t} spam={!!isSpam} mine={mine}
          single={msgs.length === 1} open={expanded.has(msg.id)} onToggle={() => toggle(msg.id)}
          onOpenAttachment={onOpenAttachment}
          // AI summary sits in the most recent message, between the header and the body.
          summarySlot={i === msgs.length - 1 ? summaryNode : undefined} />
      ))}
    </div>
  );
}

// Gmail-style snooze presets: later (+3h), tonight (6pm), tomorrow (8am), next week
// (Monday 8am). Calculated from now — always in the future.
function snoozeOptions(): { key: string; when: Date }[] {
  const now = new Date();
  const at = (d: Date, h: number) => { const x = new Date(d); x.setHours(h, 0, 0, 0); return x; };
  const later = new Date(now.getTime() + 3 * 3600_000);
  let evening = at(now, 18);
  if (evening <= now) evening = at(new Date(now.getTime() + 86400_000), 18);
  const tomorrow = at(new Date(now.getTime() + 86400_000), 8);
  const nextMon = at(now, 8);
  do { nextMon.setDate(nextMon.getDate() + 1); } while (nextMon.getDay() !== 1); // next Monday
  return [
    { key: "later", when: later },
    { key: "evening", when: evening },
    { key: "tomorrow", when: tomorrow },
    { key: "nextWeek", when: nextMon },
  ];
}

