import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import type { WebmailSession } from "./auth";
import type { Mailbox, EmailAttachment, EmailSummary, UploadedBlob } from "../jmap/types";
import type { ListSort } from "../jmap/mailSort";
import { MailReader } from "./MailReader";
import { Compose, type ComposeInit } from "./Compose";
import { addressNames, joinEmails } from "./replyAddressing";
import { ScheduledModal } from "./ScheduledModal";
import { AIDrawer } from "./AIDrawer";
import { AttachmentViewer } from "./AttachmentViewer";
import { RulesView } from "./RulesView";
import { EventModal } from "./EventModal";
import { ExtractTasksModal } from "./ExtractTasksModal";
import { toast } from "./toast";
import { backend, contactsApi, labelKeyword } from "./backend";
import { IcFolder, IcChevron } from "../panel/icons";
import { MailAdvancedSearch } from "./MailAdvancedSearch";
import { sortFolders, folderLabel } from "./mailFolders";
import { useResizableListWidth } from "./useResizableListWidth";
import { useMailKeyboardNav } from "./useMailKeyboardNav";
import { MailSidebar } from "./MailSidebar";
import { MailListToolbar } from "./MailListToolbar";
import { MailSelectionBanners } from "./MailSelectionBanners";
import { MailListRow } from "./MailListRow";
import { MailEmptyFolderModal } from "./MailEmptyFolderModal";
import { MailDestroyModal } from "./MailDestroyModal";
import { useMailActions } from "./useMailActions";
import type { MailOp } from "./mailActions";
import { addressFilter, filterKey, selectAllFilter } from "./mailListFilter";
import { useMailFolderAdmin } from "./useMailFolderAdmin";
import { useDebouncedValue } from "./useDebouncedValue";
import { QueryError } from "./QueryError";
import { useUnreadOverride } from "./useUnreadOverride";
import "./mail.css";

export function MailView({ session, search: typed, sub, sub2, advOpen = false, onAdvClose }: { session: WebmailSession; search: string; sub?: string; sub2?: string; advOpen?: boolean; onAdvClose?: () => void }) {
  const { t, i18n } = useTranslation();
  const svc = session.service;
  const qc = useQueryClient();
  // The search box queries once the person stops typing, not once per keystroke.
  const search = useDebouncedValue(typed.trim(), 300);
  // Real-time JMAP push lives in App (global). Here just the refetchInterval as a fallback.

  // Auto-refreshes the folder counters (new emails / read) every 20s and on window focus.
  const boxesQ = useQuery({
    queryKey: ["mailboxes"], queryFn: () => svc.mailboxes(), retry: false,
    refetchInterval: 20000, refetchOnWindowFocus: true,
  });
  // Multiple compose windows at once (new ones and drafts), stacked at the bottom — like Gmail.
  const [composers, setComposers] = useState<{ id: number; init: ComposeInit }[]>([]);
  const composerSeq = useRef(0);
  const openComposer = (init: ComposeInit) => setComposers((cs) => {
    // Opening a draft that's already open doesn't duplicate it — keeps the existing window.
    if (init.draftId && cs.some((c) => c.init.draftId === init.draftId)) return cs;
    return [...cs, { id: ++composerSeq.current, init }];
  });
  // Closing a composer (sent or discarded) also reloads the open conversation, so a reply just
  // sent shows up in it.
  const closeComposer = (id: number) => { setComposers((cs) => cs.filter((c) => c.id !== id)); refresh(); };
  const [scheduledOpen, setScheduledOpen] = useState(false);
  const [aiOriginal, setAiOriginal] = useState<{ original: string; reply: ComposeInit } | null>(null);
  const [extract, setExtract] = useState<{ subject: string; body: string; emailId: string } | null>(null);
  const [viewAtt, setViewAtt] = useState<EmailAttachment | null>(null);
  const [meetTitle, setMeetTitle] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();

  // List column width: user-resizable (grabbing the edge), with a guaranteed MINIMUM
  // and persisted per device (localStorage — depends on the screen, not the account).
  const { listW, resizing, startResize } = useResizableListWidth();
  const nav = useNavigate();
  // Automations live INSIDE mail: that's where the rules act. In the URL, like everything else.
  const rules = sub === "rules";
  // Starred is a VIEW (marks $flagged), not a folder: the message stays where it is.
  const starred = sub === "starred";
  // View by label: /mail/mail/label:<id>. Like Starred, filters by keyword, without changing folder.
  const labelId = !rules && !starred && sub?.startsWith("label:") ? sub.slice("label:".length) : null;
  const labelsQ = useQuery({ queryKey: ["labels"], queryFn: () => backend.labels(), retry: false });
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  // Batch selection. Set (not array): checking/unchecking 50 rows has to be O(1).
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [bulkMove, setBulkMove] = useState(false);
  const [folderMenu, setFolderMenu] = useState(false); // folder drawer on phone

  // The URL carries EVERYTHING: /mail/mail/<folder>/<emailId>?p=<page>. Folder is the role (inbox,
  // sent…) or the custom folder's id — this way the link is readable and copyable. Same for the
  // open email and the page.
  const urlPage = Math.max(1, Number(params.get("p")) || 1);
  const selected = sub2 && !rules && !starred ? sub2 : null;

  // ?to=<email>: someone requested "send email" from outside (e.g. a contact's card). Opens the
  // compose window already addressed and clears the parameter, otherwise a refresh would reopen it.
  const to = params.get("to");
  useEffect(() => {
    if (!to) return;
    openComposer({ to });
    setParams({}, { replace: true });
  }, [to, setParams]);

  // ?vcard=<id>: "send contact" from the card — opens compose with the card (.vcf) already
  // attached. Fetches the file from the API and clears the parameter (otherwise a refresh would
  // reattach it).
  const vcardId = params.get("vcard");
  const vcardName = params.get("vname") || "";
  useEffect(() => {
    if (!vcardId) return;
    setParams({}, { replace: true });
    contactsApi.vcardFile(vcardId)
      .then((file) => openComposer({
        attachFiles: [file],
        subject: vcardName ? t("webmail.compose.vcardSubject", { name: vcardName }) : "",
      }))
      .catch(() => toast(t("webmail.actionFailed")));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vcardId, setParams]);

  const folders = useMemo(() => sortFolders(boxesQ.data ?? []), [boxesQ.data]);
  // The URL's folder (`sub`) can be a ROLE (inbox, sent…) or a custom folder's id. Without `sub`
  // — and not rules/starred — it's the inbox.
  const folderKey = rules || starred || labelId ? null : sub ?? null;
  const activeFolder = folderKey
    ? (folders.find((f) => f.role === folderKey)?.id ?? folders.find((f) => f.id === folderKey)?.id ?? null)
    : (folders.find((f) => f.role === "inbox")?.id ?? folders[0]?.id ?? null);

  // Stable slug for a folder in the URL: the role when it exists (readable), otherwise the id.
  const folderSlug = (f?: Mailbox) => f?.role ?? f?.id ?? "inbox";
  // Choosing a folder leaves the advanced search, as in any mail client (see the effect below).
  const openFolder = (f: Mailbox) => { setAdvFilter(null); nav(`/mail/mail/${folderSlug(f)}`); };
  // Base URL when opening/closing an email. Label has its own base; the rest keeps the previous
  // behavior (starred falls back to the active folder, as before).
  const viewBase = labelId ? `label:${labelId}` : (() => { const f = folders.find((x) => x.id === activeFolder); return f ? folderSlug(f) : "inbox"; })();
  // Opening/closing an email PRESERVES the query string (?p=2…): without this, clicking an email
  // on page 2 threw the list back to page 1.
  const keepParams = (path: string) => { const q = params.toString(); return q ? `${path}?${q}` : path; };
  const openEmail = (id: string) => nav(keepParams(`/mail/mail/${viewBase}/${id}`));
  const closeEmail = () => nav(keepParams(`/mail/mail/${viewBase}`));
  const goPage = (n: number) => setParams((prev) => { const q = new URLSearchParams(prev); if (n <= 1) q.delete("p"); else q.set("p", String(n)); return q; }, { replace: true });

  // Advanced search (Gmail-style): when a JMAP filter is active, it overrides simple search.
  // The panel opens from the chevron in the top search bar (advOpen comes from App).
  const [advFilter, setAdvFilter] = useState<Record<string, unknown> | null>(null);
  // It applies to the view it was run from: moving to another folder, Starred or a label (sidebar,
  // link or browser history) clears it, so the folder shows its own messages.
  const viewKey = rules ? "rules" : starred ? "starred" : labelId ? `label:${labelId}` : activeFolder;
  const lastView = useRef(viewKey);
  useEffect(() => {
    if (lastView.current && viewKey && lastView.current !== viewKey) setAdvFilter(null);
    if (viewKey) lastView.current = viewKey;
  }, [viewKey]);
  // A new term typed in the search box replaces the advanced search: otherwise the box would do nothing.
  useEffect(() => { if (search) setAdvFilter(null); }, [search]);

  // The list reloads on its own (new emails without reloading the page). Search doesn't stay in polling.
  // Separation by address (Mac Mail style): an alias delivers to the SAME mailbox, so "separating"
  // means filtering by recipient, not opening a new account. Without aliases, none of this shows up.
  const addrQ = useQuery({ queryKey: ["my-addresses"], queryFn: () => backend.myAddresses(), retry: false, staleTime: 300000 });
  const aliases = addrQ.data?.aliases ?? [];
  const [addrFilter, setAddrFilter] = useState(""); // "" = everything arriving at the mailbox
  const [addrOpen, setAddrOpen] = useState(false);   // mailbox menu open
  // "Unread only": the folder counter counts what's in the WHOLE MAILBOX, not what fits on the 1st
  // page — an old unread message sits further down and the number looks made up. This shows them,
  // and only them.
  const [unreadOnly, setUnreadOnly] = useState(false);
  // The address filter turns into an advanced search limited to the current folder: to/cc with the address.
  const addrJmapFilter = useMemo(() => addressFilter(activeFolder, addrFilter, unreadOnly), [addrFilter, unreadOnly, activeFolder]);

  // A new search term or filter shows its results from the first page: the page number of the
  // previous result set would point past the end of a shorter one. The render that sees the change
  // already queries page 1; the effect then drops ?p= from the URL.
  // List order (date | sender | subject), applied by the server to the whole view, not to one page.
  const [sortBy, setSortBy] = useState<"date" | "from" | "subject">("date");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const sort: ListSort = { property: sortBy === "date" ? "receivedAt" : sortBy, isAscending: sortDir === "asc" };
  const listFilterKey = filterKey({ search, advFilter, addrFilter, unreadOnly }) + `|${sortBy}:${sortDir}`;
  const lastFilterKey = useRef(listFilterKey);
  const filterChanged = lastFilterKey.current !== listFilterKey;
  const page = filterChanged ? 1 : urlPage;
  const position = (page - 1) * 50;
  useEffect(() => {
    if (!filterChanged) return;
    lastFilterKey.current = listFilterKey;
    if (urlPage > 1) goPage(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listFilterKey]);

  // The search box leaves Trash and Spam out, unless one of them is the folder being looked at.
  const excludeBoxes = folders.filter((f) => (f.role === "trash" || f.role === "junk") && f.id !== activeFolder).map((f) => f.id);
  const listQ = useQuery({
    queryKey: ["emails", advFilter ? `adv:${JSON.stringify(advFilter)}` : search ? `s:${search}:${excludeBoxes.join(",")}` : starred ? "starred" : labelId ? `label:${labelId}` : activeFolder, addrFilter, unreadOnly, page, sortBy, sortDir],
    queryFn: () => (advFilter ? svc.searchAdvanced(advFilter, position, 50, true, sort)
      : search ? svc.search(search, position, 50, { sort, exclude: excludeBoxes })
      : starred ? svc.listStarred(position, 50, sort)
      : labelId ? svc.listByLabel(labelKeyword(labelId), position, 50, sort)
      // No collapsing when unread ones are requested: collapsed, the conversation shows the most
      // recent message and the filter would stop finding the old unread reply.
      : addrJmapFilter ? svc.searchAdvanced(addrJmapFilter, position, 50, !unreadOnly, sort)
      : svc.listEmails(activeFolder!, position, 50, sort)),
    enabled: advFilter ? true : search ? search.length > 1 : starred || !!labelId || !!activeFolder,
    refetchInterval: (search || advFilter) ? false : 20000, refetchOnWindowFocus: true, retry: false,
  });
  const emails = useMemo(() => listQ.data?.items ?? [], [listQ.data]);
  const total = listQ.data?.total ?? 0;
  const searchTooShort = !advFilter && search.length === 1;

  // Folder badge: the server count, or the real count measured by "unread only" (useUnreadOverride).
  const { unreadOf } = useUnreadOverride({
    folders, activeFolder, total: listQ.data?.total, measuring: unreadOnly && !addrFilter,
  });

  // Unread messages the address filter hides: the folder counter counts the WHOLE mailbox, so
  // with an address chosen it can say "1" without the list showing anything unread. Only
  // calculated on the 1st page — on later ones what's visible doesn't represent the folder and the
  // notice would be misleading.
  const hiddenUnread = useMemo(() => {
    if (!addrFilter || page > 1 || search || starred || labelId) return 0;
    const fo = folders.find((f) => f.id === activeFolder);
    const folderUnread = fo ? unreadOf(fo) : 0;
    if (folderUnread === 0) return 0;
    const visible = emails.filter((m) => !m.keywords?.$seen).length;
    return Math.max(0, folderUnread - visible);
  }, [addrFilter, page, search, starred, labelId, folders, activeFolder, emails, unreadOf]);

  // Switching folder/page/search resets the selection: a batch marked in a list that's no longer
  // visible would apply actions to messages outside the view.
  useEffect(() => { setSel(new Set()); }, [activeFolder, page, listFilterKey, starred, labelId]);
  useEffect(() => { if (search || starred || labelId) setUnreadOnly(false); }, [search, starred, labelId]);

  // Keyboard navigation (Gmail-style, useMailKeyboardNav). Opening a conversation (click, link,
  // history) moves the keyboard focus to its row, so the shortcuts never act on an older row.
  const [focusIdx, setFocusIdx] = useState(-1);
  useEffect(() => { setFocusIdx(-1); }, [activeFolder, page, search, starred, labelId, sortBy, sortDir]);
  useEffect(() => {
    const i = selected ? emails.findIndex((m) => m.id === selected) : -1;
    if (i >= 0) setFocusIdx(i);
  }, [selected, emails]);
  const focusedId = focusIdx >= 0 && focusIdx < emails.length ? emails[focusIdx].id : null;
  useEffect(() => { if (focusedId) document.querySelector(`[data-mrow="${focusedId}"]`)?.scrollIntoView({ block: "nearest" }); }, [focusedId]);

  // Reloads the list, the folder counters and the open conversation after any change.
  const refresh = () => { void listQ.refetch(); void boxesQ.refetch(); void qc.invalidateQueries({ queryKey: ["thread"] }); };

  // --- Batch selection ---
  const allOnPage = emails.length > 0 && emails.every((m) => sel.has(m.id));
  const toggleOne = (id: string) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const toggleAll = () => setSel(allOnPage ? new Set() : new Set(emails.map((m) => m.id)));

  // "Select all N" (across all pages): every message of the view being listed -- the folder, the
  // label, Starred, the advanced search or the address/unread filter. Not offered for the search
  // box, whose matches are not one query.
  const wholeViewFilter = selectAllFilter({
    advFilter, search, starred, labelKeyword: labelId ? labelKeyword(labelId) : null, activeFolder, addrFilter, unreadOnly,
  });
  async function selectWholeView() {
    if (!wholeViewFilter) return;
    try { setSel(new Set(await svc.allIds(wholeViewFilter))); }
    catch { toast(t("webmail.actionFailed")); }
  }

  const inboxId = folders.find((f) => f.role === "inbox")?.id ?? null;
  const junkId = folders.find((f) => f.role === "junk")?.id ?? null;
  const activeRole = folders.find((f) => f.id === activeFolder)?.role ?? null;
  // OUTGOING folders (sent/drafts): the listing shows the RECIPIENT ("To: …"), not the
  // sender — like Gmail. In the others we show the sender.
  const outgoing = activeRole === "sent" || activeRole === "drafts";
  // Views that MIX folders (Starred, search, label): show a chip with each message's folder,
  // like Gmail. In a normal folder it would be redundant (all the same), so it's omitted.
  const mixedView = starred || !!labelId || !!search || !!advFilter;
  const folderChip = (m: EmailSummary) => {
    if (!mixedView || !m.mailboxIds) return null;
    const cands = Object.keys(m.mailboxIds)
      .filter((k) => m.mailboxIds![k])
      .map((id) => folders.find((f) => f.id === id))
      .filter(Boolean) as Mailbox[];
    if (!cands.length) return null;
    const f = cands.find((c) => c.role) ?? cands[0]; // prefers the system folder (inbox, sent…)
    return <span className="row-folder">{folderLabel(t, f)}</span>;
  };
  // "Not spam" in the Spam folder; "Mark as spam" in the others. No action in Sent/Trash.
  const spamAction = (() => {
    if (search || !selected) return undefined;
    if (activeRole === "junk" && inboxId) {
      return { label: t("webmail.notSpam"), junk: false, dest: inboxId };
    }
    if (junkId && (activeRole === "inbox" || activeRole === "archive")) {
      return { label: t("webmail.markSpam"), junk: true, dest: junkId };
    }
    return undefined;
  })();

  const trashId = folders.find((f) => f.role === "trash")?.id ?? null;
  // 1-click archive: moves to the Archive folder (role archive). Only where it makes sense — not
  // in Sent/Drafts/Trash nor already inside Archive, and never during a search.
  const archiveId = folders.find((f) => f.role === "archive")?.id ?? null;
  // Applicable in any folder except Archive/Sent/Drafts/Trash; the Archive folder is created
  // on demand if it doesn't exist yet (ensureArchiveMailbox).
  const canArchive = !search && !["archive", "sent", "drafts", "trash"].includes(activeRole ?? "");
  // Snooze: moves the message to "Snoozed" and records the time; the worker returns it to the
  // inbox. Applicable outside Sent/Drafts/Trash and without a search.
  const canSnooze = !search && !["sent", "drafts", "trash"].includes(activeRole ?? "");

  // --- Actions (useMailActions) ---
  // Every action covers the whole conversation inside the folder being listed: a row stands for
  // a conversation, and the open reader shows one. Rows of views that do not collapse (Starred,
  // labels, "unread only") are single messages and act alone. The folder scope is null in views
  // that mix folders; there a conversation is scoped to the row message's own folders.
  const folderView = !search && !advFilter && !starred && !labelId ? activeFolder : null;
  const collapsedList = !starred && !labelId && !(addrJmapFilter && unreadOnly);
  // Trash and Spam: "delete" is permanent (after confirmation); everywhere else it moves to Trash.
  const destroyOnDelete = !!folderView && (activeRole === "trash" || activeRole === "junk");
  const actions = useMailActions({ svc, t, folderId: folderView, destroyOnDelete, trashId, archiveId, selected, closeEmail, refresh });
  const rowAct = (id: string, op: MailOp) => actions.run([id], op, { expand: id === selected || collapsedList });
  const readerAct = (op: MailOp) => { if (selected) void actions.run([selected], op, { expand: true }); };
  // A whole-folder selection ("select all N") already lists every message of the folder.
  const bulkAct = (op: MailOp) => void actions.run([...sel], op, {
    expand: collapsedList && sel.size <= emails.length, after: () => setSel(new Set()),
  });
  // Starring doesn't change folder: it only marks it.
  const toggleStar = (id: string, on: boolean) => rowAct(id, { kind: "star", on });
  // Dragging onto a folder = a real move. Into Spam marks it as spam; out of Spam, as not spam.
  const dropInto = async (folderId: string) => {
    const id = dragId;
    setDragId(null); setDropOn(null);
    if (id) await rowAct(id, { kind: "move", dest: folderId, junk: folderId === junkId ? true : activeRole === "junk" ? false : undefined });
  };

  // "Move to" menu targets: every folder except the current one and trash (which has its own button).
  const moveTargets = folders
    .filter((f) => f.id !== activeFolder && f.role !== "trash")
    .map((f) => ({ id: f.id, label: folderLabel(t, f) }));

  async function emptyNow() {
    const box = folders.find((f) => f.id === activeFolder);
    if (!box) return;
    setConfirmEmpty(false);
    try { const n = await svc.emptyMailbox(box.id); toast(t("webmail.emptied", { n })); }
    catch { toast(t("webmail.actionFailed")); }
    refresh();
  }

  useMailKeyboardNav({
    emails, focusIdx, setFocusIdx, composersCount: composers.length, canArchive,
    canDelete: !!trashId || destroyOnDelete, selected, openRow, toggleOne,
    onArchive: (id) => rowAct(id, { kind: "archive" }), onDelete: (id) => rowAct(id, { kind: "trash" }),
  });

  const folderAdmin = useMailFolderAdmin({
    svc, t, activeFolder, onChanged: () => void boxesQ.refetch(), onActiveDeleted: () => nav("/mail/mail"),
  });

  // Opens a draft in the composer (Drafts folder): loads the email and fills in Compose.
  async function openDraft(id: string) {
    // A scheduled message is an ordinary draft the outbox points at; editing it replaces that draft,
    // so the schedule is canceled first and the person is told.
    const rel = await backend.outboxReleaseDraft(id).catch(() => ({ canceled: false }));
    if (rel.canceled) { toast(t("webmail.scheduled.canceledForEdit")); void qc.invalidateQueries({ queryKey: ["outbox"] }); }
    let m: Awaited<ReturnType<typeof svc.getEmail>>;
    try { m = await svc.getEmail(id); }
    catch { toast(t("webmail.actionFailed")); refresh(); return; }
    const part = m.textBody?.[0]?.partId;
    const body = part ? m.bodyValues[part]?.value ?? "" : m.preview;
    // Preserves the draft's HTML (formatting, inline images) instead of only reloading the text.
    const htmlMeta = m.htmlBody?.[0];
    const bodyHtml = htmlMeta?.type === "text/html" ? m.bodyValues[htmlMeta.partId]?.value : undefined;
    // Restores the draft's attachments (blobs already on the server). Inline images keep their cid,
    // so the next save puts them back inline next to the HTML that references them.
    const attachments: UploadedBlob[] = (m.attachments ?? [])
      .map((a) => ({ blobId: a.blobId, type: a.type, name: a.name || t("webmail.reader.attachment"), size: a.size, ...(a.cid ? { cid: a.cid } : {}) }));
    // Every header the composer edits comes back: the next autosave replaces this draft, so
    // anything not restored here (Cc, Bcc, From) would be lost for good.
    openComposer({
      to: joinEmails(m.to ?? []), cc: joinEmails(m.cc ?? []) || undefined, bcc: joinEmails(m.bcc ?? []) || undefined,
      from: m.from?.[0]?.email, names: addressNames(m.to, m.cc, m.bcc),
      subject: m.subject, body, bodyHtml: bodyHtml || undefined, draftId: id,
      attachments: attachments.length ? attachments : undefined,
      inReplyTo: m.inReplyTo, references: m.references,
    });
  }

  function openRow(id: string, unread: boolean) {
    if (activeRole === "drafts" && !search) { void openDraft(id); return; }
    openEmail(id);
    // On opening an unread one: marks it read and updates the list AND the folder counters.
    // The row is a conversation and opening it shows the whole thing: marking only the
    // representative left its siblings unread and the mailbox still counting them. Without a
    // threadId (uncollapsed list) only this one gets marked.
    if (unread) {
      const m = emails.find((e) => e.id === id);
      void (m?.threadId ? svc.markThreadRead(m.threadId) : svc.markRead(id, true))
        .then(refresh, () => { toast(t("webmail.actionFailed")); refresh(); });
    }
  }

  const listTitle = search || advFilter ? t("webmail.searchResults") : starred ? t("webmail.starred")
    : labelId ? (labelsQ.data?.find((l) => l.id === labelId)?.name ?? t("webmail.labels.label"))
    : folderLabel(t, folders.find((f) => f.id === activeFolder));
  const listFailed = listQ.isError || (boxesQ.isError && !boxesQ.data);

  return (
    <div className={"mailgrid" + (rules ? " rules-mode" : "") + (selected ? " reading" : "")}
      style={{ "--listw": listW + "px" } as React.CSSProperties}>
      <MailSidebar
        folderMenu={folderMenu} setFolderMenu={setFolderMenu}
        onCompose={() => { if (rules) nav("/mail/mail"); openComposer({}); }}
        aliases={aliases} primary={addrQ.data?.primary ?? ""} addrFilter={addrFilter} setAddrFilter={setAddrFilter}
        addrOpen={addrOpen} setAddrOpen={setAddrOpen}
        boxes={boxesQ.data ?? []} activeFolder={activeFolder} search={search} starred={starred}
        dragId={dragId} dropOn={dropOn} setDropOn={setDropOn}
        onOpenFolder={openFolder} onDropInto={dropInto}
        unreadOf={unreadOf} unreadOnly={unreadOnly} setUnreadOnly={setUnreadOnly}
        {...folderAdmin}
        labels={labelsQ.data ?? []} labelId={labelId}
        nav={nav} onOpenScheduled={() => setScheduledOpen(true)} rules={rules} t={t}
      />

      {rules ? <RulesView session={session} /> : (<>
      <section className="list">
        <div className={"list-resizer" + (resizing ? " dragging" : "")} onPointerDown={startResize}
          role="separator" aria-orientation="vertical" aria-label={t("webmail.list.resize")} />
        <div className="mobtop">
          <button className="ib" onClick={() => setFolderMenu(true)} aria-label={t("webmail.list.folders")}><IcFolder size={18} /></button>
          <b>{listTitle}</b>
        </div>
        {/* Action bar: select-all, batch actions, empty (Trash/Spam), and pagination — like
            Gmail. Only shows what makes sense in context. */}
        <MailListToolbar
          search={search} starred={starred} advFilter={advFilter} setAdvFilter={setAdvFilter}
          onRefresh={refresh} sel={sel} allOnPage={allOnPage} toggleAll={toggleAll}
          emails={emails} sortBy={sortBy} sortDir={sortDir} setSortBy={setSortBy} setSortDir={setSortDir}
          onBulk={bulkAct} deleteForever={destroyOnDelete} canTrash={!!trashId} activeRole={activeRole} bulkMove={bulkMove} setBulkMove={setBulkMove}
          moveTargets={moveTargets} title={listTitle} total={total} onRequestEmpty={() => setConfirmEmpty(true)}
          page={page} position={position} goPage={goPage} t={t}
        />

        <MailSelectionBanners allOnPage={allOnPage} canSelectAll={!!wholeViewFilter} total={total} emails={emails}
          sel={sel} onSelectWholeFolder={() => void selectWholeView()} onClearSelection={() => setSel(new Set())} t={t} />

        {/* The folder counter is for the WHOLE mailbox; with an address chosen, an unread message
            addressed to another address falls outside the list and the number looked like it was
            lying. This says what's actually going on. */}
        {unreadOnly && (
          <div className="mlist-note">
            {t("webmail.unreadOnly")}{" "}
            <button onClick={() => setUnreadOnly(false)}>{t("webmail.showAllMessages")}</button>
          </div>
        )}
        {!unreadOnly && hiddenUnread > 0 && (
          <div className="mlist-note">
            {t("webmail.unreadElsewhere", { count: hiddenUnread })}{" "}
            <button onClick={() => setAddrFilter("")}>{t("webmail.accountsAll")}</button>
          </div>
        )}

        {listFailed ? <QueryError message={t("webmail.list.loadFailed")} onRetry={() => { void boxesQ.refetch(); void listQ.refetch(); }} />
          : searchTooShort ? <div className="empty">{t("webmail.list.searchMinChars")}</div>
          : listQ.isLoading ? <div className="loading">…</div>
          : emails.length === 0 ? <div className="empty">{t("webmail.emptyFolder")}</div>
          : emails.map((m) => (
            <MailListRow key={m.id} m={m} outgoing={outgoing} selected={selected} focusedId={focusedId}
              dragId={dragId} picked={sel.has(m.id)} locale={i18n.language} folderChip={folderChip}
              onOpen={openRow} onDragStart={setDragId} onDragEnd={() => { setDragId(null); setDropOn(null); }}
              onToggleOne={toggleOne} onToggleStar={toggleStar} t={t} />
          ))}
      </section>

      <section className="reader">
        {selected && (
          <div className="mobtop">
            <button className="ib" onClick={closeEmail} aria-label={t("common.back")}><IcChevron size={18} className="left" /></button>
            <b>{t("webmail.apps.mail")}</b>
          </div>
        )}
        <MailReader service={svc} emailId={selected} locale={i18n.language} me={session.email}
          isSpam={activeRole === "junk"}
          onReply={(draft) => openComposer(draft)}
          onDraftAI={(original, reply) => setAiOriginal({ original, reply })}
          onExtractTasks={(subject, body) => setExtract({ subject, body, emailId: selected ?? "" })}
          onSchedule={(subject) => setMeetTitle(subject)}
          spamAction={spamAction ? { label: spamAction.label, junk: spamAction.junk, run: () => readerAct({ kind: "move", dest: spamAction.dest, junk: spamAction.junk }) } : undefined}
          moveTargets={moveTargets}
          onMove={(id) => readerAct({ kind: "move", dest: id })}
          onArchive={canArchive ? () => readerAct({ kind: "archive" }) : undefined}
          onSnooze={canSnooze ? (wake) => readerAct({ kind: "snooze", wake }) : undefined}
          onTrash={() => readerAct({ kind: "trash" })}
          onMarkUnread={() => readerAct({ kind: "read", on: false })}
          onOpenAttachment={(a) => setViewAtt(a)} />
      </section>
      </>)}

      {composers.map((c, i) => (
        <Compose key={c.id} service={svc} from={session.email} initial={c.init} dockIndex={i}
          onClose={() => closeComposer(c.id)} />
      ))}
      {scheduledOpen && <ScheduledModal onClose={() => setScheduledOpen(false)} onOpenDraft={(eid) => { setScheduledOpen(false); void openDraft(eid); }} />}
      {aiOriginal !== null && (
        <AIDrawer original={aiOriginal.original} onClose={() => setAiOriginal(null)}
          onUse={(text) => { const r = aiOriginal.reply; setAiOriginal(null); openComposer({ ...r, body: text }); }} />
      )}
      {extract && <ExtractTasksModal subject={extract.subject} body={extract.body} sourceEmailId={extract.emailId} onClose={() => setExtract(null)} />}
      {actions.pendingDestroyCount > 0 && (
        <MailDestroyModal count={actions.pendingDestroyCount} onCancel={actions.cancelDestroy} onConfirm={() => void actions.confirmDestroy()} t={t} />
      )}
      {confirmEmpty && (
        <MailEmptyFolderModal total={total} onCancel={() => setConfirmEmpty(false)} onConfirm={() => void emptyNow()} t={t} />
      )}

      {advOpen && (
        <MailAdvancedSearch folders={folders} folderLabel={(f) => folderLabel(t, f)}
          onClose={() => onAdvClose?.()}
          onSearch={(filter) => { setAdvFilter(filter); onAdvClose?.(); goPage(1); }} />
      )}
      {viewAtt && <AttachmentViewer service={svc} attachment={viewAtt} onClose={() => setViewAtt(null)} />}
      {meetTitle !== null && (
        <EventModal day={new Date()} prefillTitle={t("webmail.ai.meetingFrom") + (meetTitle ? ` — ${meetTitle}` : "")}
          onClose={() => setMeetTitle(null)} onSaved={() => { setMeetTitle(null); toast(t("cal.created")); }} />
      )}
    </div>
  );
}
