import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { renderRich } from "./richtext";
import { MdEditor } from "./MdEditor";
import { useMutation, useQuery } from "@tanstack/react-query";
import { backend, contactsApi, colleaguesApi, type Card, type Column } from "./backend";
import { changedCardFields } from "./kanbanEdits";
import { TaskComments } from "./TaskComments";
import { TaskChecklist } from "./TaskChecklist";
import { TaskAttachments } from "./TaskAttachments";
import { TaskActivityLog } from "./TaskActivityLog";
import { AssigneePicker, SearchAddPicker, LabelPicker, ContactPicker } from "./TaskPickers";
import { InlineConfirm } from "./InlineConfirm";
import { api } from "../api";
import { toast, toastAction } from "./toast";
import { Spinner } from "./Spinner";
import { publicUrl } from "../apiBase";
import { hueFor, initials } from "./util";
import { IcTrash, IcX, IcSparkle, IcPencil, IcLink, IcArchive, IcShare } from "../panel/icons";
import { useDisabledApps } from "./AdminView";
import { ShareCardChatDrawer } from "./ShareCardChatDrawer";

export { TASK_COLORS } from "./TaskPickers";

const PRIORITIES = ["low", "normal", "high", "urgent"] as const;

// Create/edit task (card) modal. Assignee via contact autocomplete; label with color;
// due date; column choice. Delete button in edit mode. No prompt/alert.
// Task modal in two columns: the task on the left, the comments on the right (with their own
// scroll). Opens in READ mode — editing is one click on the pencil. It used to be a giant form,
// and the conversation ended up pushed way below the fold.
//
// `card == null` (new task) → opens already in edit mode and with no comments column: there is
// nothing to comment on in a task that does not exist yet.
// Soft tints (guaranteed contrast: fixed dark text over any of them).
const CARD_COLORS = ["#fde2dd", "#fcecc5", "#d8f0d3", "#d7e9f7", "#e6def3", "#fbdaeb", "#e0f0ee", "#efe9df"];

export function TaskModal({ boardId, columns, card, columnId, initialTitle, boardCards = [], assignees = [], deps = [], canEdit = true, onChanged, onClose, onSaved }: {
  boardId: string;
  columns: Column[];
  card?: Card | null;
  columnId?: string;
  initialTitle?: string; // e.g. a selected snippet from the meeting notes
  boardCards?: Card[]; // for the dependency picker
  assignees?: { card_id: string; user_id: string; name: string }[]; // additional assignees (all cards)
  deps?: { card_id: string; depends_on_id: string; dep_title: string; dep_column: string }[];
  canEdit?: boolean; // editor role on the board; a viewer only reads the task and its comments
  onChanged?: () => void; // reloads the board after touching assignees/dependencies
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, i18n } = useTranslation();
  const me = useQuery({ queryKey: ["me"], queryFn: api.me, retry: false }).data;
  const [editing, setEditing] = useState(!card);
  // ESC closes — the same gesture as the standard drawer container (Drawer). The task keeps its
  // two-column layout, so it reuses the .drawer classes instead of the component, but the behavior is the same.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const [title, setTitle] = useState(card?.title ?? initialTitle ?? "");
  const [description, setDescription] = useState(card?.description ?? "");
  const [label, setLabel] = useState(card?.label ?? "");
  const [assigneeId, setAssigneeId] = useState(card?.assignee_id ?? "");
  const [due, setDue] = useState(card?.due ?? "");
  const [startDate, setStartDate] = useState(card?.start_date ?? "");
  const [priority, setPriority] = useState(card?.priority ?? "normal");
  const [col, setCol] = useState(card?.column_id ?? columnId ?? columns[0]?.id ?? "");
  const [contactId, setContactId] = useState(card?.contact_id ?? "");
  const [color, setColor] = useState(card?.color ?? "");
  // The card as it was when editing started: saving sends only the fields changed since then, so a
  // colleague's concurrent edit of another field is kept.
  const [base, setBase] = useState<Card | null>(card ?? null);
  const [confirmDel, setConfirmDel] = useState(false);
  // While reading, the form follows the latest card from the board (realtime refresh).
  useEffect(() => {
    if (editing || !card) return;
    setTitle(card.title); setDescription(card.description); setLabel(card.label);
    setAssigneeId(card.assignee_id ?? ""); setDue(card.due); setStartDate(card.start_date ?? "");
    setPriority(card.priority || "normal"); setCol(card.column_id); setContactId(card.contact_id ?? "");
    setColor(card.color ?? "");
  }, [card, editing]);
  const startEdit = () => { setBase(card ?? null); setEditing(true); };
  const [shareChat, setShareChat] = useState(false);
  const [idea, setIdea] = useState("");

  const people = useQuery({ queryKey: ["colleagues"], queryFn: () => colleaguesApi.list(), retry: false });
  const contacts = useQuery({ queryKey: ["contacts"], queryFn: () => contactsApi.list(), retry: false });
  // Tenant's label catalog (name + color): the card's labels link to it.
  const labelsCat = useQuery({ queryKey: ["labels"], queryFn: () => backend.labels(), retry: false });
  const labelColor = (name: string) => labelsCat.data?.find((l) => l.name === name)?.color;

  // AI: expands a short idea into a title + objective description. If the idea field is
  // empty, uses the Title itself as the seed (avoids a "button does nothing" feel when there's only a title).
  const aiSeed = idea.trim() || title.trim();
  const plan = useMutation({
    mutationFn: () => backend.planTask(aiSeed),
    onSuccess: (d) => { if (d.title) setTitle(d.title); if (d.description) setDescription(d.description); setIdea(""); },
    onError: (e) => toast((e as Error).message),
  });

  const save = useMutation({
    mutationFn: async () => {
      const fields = { title: title.trim(), description, label, due, start_date: startDate, priority, assignee_id: assigneeId, contact_id: contactId, color };
      if (card) {
        // The move goes first: it is the step the server may refuse (WIP limit), and a refusal
        // then leaves the task untouched instead of half saved.
        if (col !== (base ?? card).column_id) await backend.moveCard(card.id, col, card.position);
        const patch = changedCardFields(fields, base ?? card);
        if (Object.keys(patch).length > 0) await backend.updateCard(card.id, patch);
      } else {
        await backend.createCard(boardId, { column_id: col, ...fields });
      }
    },
    // Saving an existing task goes back to read mode; for a new one, it closes (the card is already on the board).
    onSuccess: () => { toast(t(card ? "webmail.kanban.saved" : "webmail.kanban.created")); if (card) { setEditing(false); onSaved(); } else onSaved(); },
    onError: (e) => toast((e as Error).message),
  });
  const del = useMutation({
    mutationFn: () => backend.deleteCard(card!.id),
    onSuccess: () => { toast(t("webmail.kanban.deleted")); onSaved(); onClose(); },
    onError: (e) => toast((e as Error).message),
    onSettled: () => setConfirmDel(false),
  });
  // Archiving removes it from the board without deleting; the "undo" toast restores it by id.
  const archive = useMutation({
    mutationFn: () => backend.archiveCard(card!.id, true),
    onSuccess: () => { const id = card!.id; toastAction(t("webmail.kanban.cardArchived"), t("common.undo"), () => backend.archiveCard(id, false).then(() => onSaved())); onSaved(); onClose(); },
    onError: (e) => toast((e as Error).message),
  });

  // The task's link is its own address — the same one the notification email uses.
  const copyLink = async () => {
    const url = publicUrl(`/mail/kanban/${boardId}/${card!.id}`);
    try {
      await navigator.clipboard.writeText(url);
      toast(t("webmail.kanban.linkCopied"));
    } catch {
      // clipboard requires a secure context (https/localhost); without it, show the link to copy by hand.
      toast(url);
    }
  };

  // Assignee and dependency changes reload the board on success and report a failure.
  const planning = (p: Promise<unknown>) => void p.then(() => onChanged?.()).catch((er) => toast((er as Error).message));

  const assigneeName = (people.data ?? []).find((p) => p.id === assigneeId);
  const contactName = (contacts.data ?? []).find((c) => c.id === contactId);
  const colName = columns.find((c) => c.id === col)?.name;
  const chatOn = !useDisabledApps().includes("chat");

  return (
    <div className="drawer-bg open" onMouseDown={onClose}>
      <div className={"drawer tk-split" + (card ? "" : " tk-new")} onMouseDown={(e) => e.stopPropagation()}>
        <header>
          <span>{card?.card_key ?? (card ? t("webmail.kanban.task") : t("webmail.kanban.newTask"))}</span>
          <div className="grow" />
          {card && chatOn && <button className="ib" title={t("webmail.kanban.shareChat")} onClick={() => setShareChat(true)}><IcShare size={15} /></button>}
          {card && <button className="ib" title={t("webmail.kanban.copyLink")} onClick={copyLink}><IcLink size={15} /></button>}
          {card && !editing && canEdit && <button className="ib" title={t("webmail.kanban.editTask")} onClick={startEdit}><IcPencil size={15} /></button>}
          <button className="ib" title={t("common.close")} onClick={onClose}><IcX size={15} /></button>
        </header>

        <div className="tk-cols">
          <div className="tk-main">
            {editing ? (
              <div className="body meet-form">
                <div className="ai-nl">
                  <IcSparkle size={15} />
                  <input value={idea} placeholder={t("webmail.kanban.aiPlaceholder")} onChange={(e) => setIdea(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter" && aiSeed) plan.mutate(); }} />
                  <button className="chipbtn" disabled={!aiSeed || plan.isPending} onClick={() => plan.mutate()}>{plan.isPending ? <Spinner size={14} /> : t("webmail.kanban.aiFill")}</button>
                </div>
                <label>{t("webmail.kanban.title")}<input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("webmail.kanban.titlePh")} /></label>
                <label>{t("webmail.kanban.description")}
                  <MdEditor value={description} onChange={setDescription} placeholder={t("webmail.kanban.mdHint")} />
                </label>
                <AssigneePicker value={assigneeId} onChange={setAssigneeId} meId={me?.id} />
                <div className="row3">
                  <label>{t("webmail.kanban.column")}
                    <select value={col} onChange={(e) => setCol(e.target.value)}>
                      {columns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </label>
                  <label>{t("webmail.kanban.startDate")}<input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} /></label>
                  <label>{t("webmail.kanban.due")}<input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></label>
                </div>
                <label>{t("webmail.kanban.priority")}
                  <select value={priority} onChange={(e) => setPriority(e.target.value)}>
                    {PRIORITIES.map((p) => <option key={p} value={p}>{t("webmail.kanban.priorities." + p)}</option>)}
                  </select>
                </label>
                <label>{t("webmail.kanban.cardColor")}
                  <div className="card-colors">
                    <button type="button" className={"cc-dot cc-none" + (color === "" ? " on" : "")} title={t("webmail.kanban.colorNone")} onClick={() => setColor("")}>×</button>
                    {CARD_COLORS.map((cc) => (
                      <button key={cc} type="button" className={"cc-dot" + (color === cc ? " on" : "")} style={{ background: cc }} onClick={() => setColor(cc)} />
                    ))}
                  </div>
                </label>
                <LabelPicker value={label} onChange={setLabel} labels={labelsCat.data ?? []} />
                <ContactPicker value={contactId} onChange={setContactId} />
              </div>
            ) : (
              <div className="tk-read">
                <h3>{title}</h3>
                {description ? <div className="tk-desc md">{renderRich(description)}</div> : <p className="tk-desc none">{t("webmail.kanban.noDescription")}</p>}
                <dl className="tk-meta">
                  <Row label={t("webmail.kanban.assignee")}>
                    {assigneeName
                      ? <span className="tk-who"><span className="av" style={{ background: hueFor(assigneeName.email) }}>{initials(assigneeName.name || assigneeName.email)}</span>{assigneeName.name || assigneeName.email}</span>
                      : card?.assignee
                        // Legacy text: someone who was never a user (migration 00026). Cannot be notified.
                        ? <span className="tk-who muted" title={t("webmail.kanban.legacyAssignee")}>{card.assignee}</span>
                        : <span className="muted">{t("webmail.kanban.noAssignee")}</span>}
                  </Row>
                  <Row label={t("webmail.kanban.column")}><span className="pnl-pill">{colName}</span></Row>
                  {priority !== "normal" && <Row label={t("webmail.kanban.priority")}><span className={"prio prio-" + priority}>{t("webmail.kanban.priorities." + priority)}</span></Row>}
                  {due && <Row label={t("webmail.kanban.due")}>{new Date(due + "T00:00").toLocaleDateString(i18n.language)}</Row>}
                  {label && <Row label={t("webmail.kanban.label")}><span className="kb-lab" style={labelColor(label) ? { background: labelColor(label)!, color: "#fff" } : undefined}>{label}</span></Row>}
                  {contactName && <Row label={t("crm.linkContact")}>{contactName.name}</Row>}
                </dl>
                {card && (
                  <div className="tk-planning">
                    <div className="tk-plan-sec">
                      <b>{t("webmail.kanban.assignees")}</b>
                      <div className="tk-chips">
                        {assignees.filter((a) => a.card_id === card.id).map((a) => (
                          <span key={a.user_id} className="tk-chip">{a.name}{canEdit && <button title={t("common.remove")} onClick={() => planning(backend.removeCardAssignee(card.id, a.user_id))}>×</button>}</span>
                        ))}
                        {canEdit && <SearchAddPicker
                          triggerLabel={"+ " + t("webmail.kanban.addAssignee")}
                          searchPlaceholder={t("webmail.kanban.searchPeople")}
                          emptyLabel={t("webmail.kanban.noPeople")}
                          options={(people.data ?? [])
                            .filter((p) => p.id !== card.assignee_id && !assignees.some((a) => a.card_id === card.id && a.user_id === p.id))
                            .map((p) => ({ id: p.id, title: p.name || p.email, subtitle: p.email, hueKey: p.email, avatar: true }))}
                          onPick={(id) => planning(backend.addCardAssignee(card.id, id))}
                        />}
                      </div>
                    </div>
                    <div className="tk-plan-sec">
                      <b>{t("webmail.kanban.dependencies")}</b>
                      <div className="tk-chips">
                        {deps.filter((d) => d.card_id === card.id).map((d) => (
                          <span key={d.depends_on_id} className="tk-chip dep">{d.dep_title}{canEdit && <button title={t("common.remove")} onClick={() => planning(backend.removeCardDep(card.id, d.depends_on_id))}>×</button>}</span>
                        ))}
                        {canEdit && <SearchAddPicker
                          triggerLabel={"+ " + t("webmail.kanban.addDependency")}
                          searchPlaceholder={t("webmail.kanban.searchIssues")}
                          emptyLabel={t("webmail.kanban.noIssues")}
                          options={boardCards
                            .filter((c) => c.id !== card.id && !deps.some((d) => d.card_id === card.id && d.depends_on_id === c.id))
                            .map((c) => ({ id: c.id, title: c.title, subtitle: c.card_key }))}
                          onPick={(id) => planning(backend.addCardDep(card.id, id))}
                        />}
                      </div>
                    </div>
                  </div>
                )}
                {card && <TaskChecklist cardId={card.id} canEdit={canEdit} />}
                {card && <TaskAttachments cardId={card.id} canEdit={canEdit} />}
                {card && <TaskActivityLog cardId={card.id} columns={columns} locale={i18n.language} />}
              </div>
            )}

            <footer>
              {card && editing && confirmDel && (
                <InlineConfirm question={t("webmail.kanban.deleteCardConfirm", { key: card.card_key ?? card.title })}
                  actionLabel={t("common.delete")} busy={del.isPending}
                  onConfirm={() => del.mutate()} onCancel={() => setConfirmDel(false)} />
              )}
              {card && editing && !confirmDel && <button className="mc-cancel" onClick={() => setConfirmDel(true)}><IcTrash size={14} /> {t("webmail.kanban.delete")}</button>}
              {card && editing && !confirmDel && <button className="chipbtn" onClick={() => archive.mutate()}><IcArchive size={14} /> {t("webmail.kanban.archive")}</button>}
              <div className="grow" />
              {editing ? (
                <>
                  <button className="chipbtn" onClick={() => (card ? setEditing(false) : onClose())}>{t("common.cancel")}</button>
                  <button className="add" disabled={!title.trim() || save.isPending} onClick={() => save.mutate()}>{t("contacts.save")}</button>
                </>
              ) : <button className="chipbtn" onClick={onClose}>{t("common.close")}</button>}
            </footer>
          </div>

          {card && (
            <div className="tk-side">
              <TaskComments cardId={card.id} meId={me?.id} canComment={canEdit} />
            </div>
          )}
        </div>
      </div>
      {shareChat && card && <ShareCardChatDrawer boardId={boardId} cardId={card.id} title={card.card_key ? `${card.card_key} — ${card.title}` : card.title} onClose={() => setShareChat(false)} />}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (<><dt>{label}</dt><dd>{children}</dd></>);
}
