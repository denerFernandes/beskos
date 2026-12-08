import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { backend, contactsApi, colleaguesApi, type Label as LabelType } from "./backend";
import { toast } from "./toast";
import { hueFor, initials } from "./util";
import { IcChevron, IcPlus } from "../panel/icons";

// Pickers of the task form: assignee, "+ add" with search, label, contact.

export const TASK_COLORS = ["#B4785F", "#3B6FB0", "#8257C7", "#B44D3A", "#2E7D5B", "#C0692F", "#C9871F"];

// Assignee picker: search + avatar (initials) + name/email, like the one used to add
// chat members. Includes "Assign to me". Picks a PERSON (colleague) so they can be notified.
export function AssigneePicker({ value, onChange, meId }: { value: string; onChange: (v: string) => void; meId?: string }) {
  const { t } = useTranslation();
  const people = useQuery({ queryKey: ["colleagues"], queryFn: () => colleaguesApi.list(), retry: false });
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const list = people.data ?? [];
  const selected = list.find((p) => p.id === value);
  const term = q.trim().toLowerCase();
  const filtered = (term ? list.filter((p) => (p.name || "").toLowerCase().includes(term) || p.email.toLowerCase().includes(term)) : list).slice(0, 8);
  const pick = (id: string) => { onChange(id); setOpen(false); setQ(""); };

  return (
    <label className="assignee-lbl">{t("webmail.kanban.assignee")}
      <div className="assignee-picker">
        <button type="button" className="assignee-current" onClick={() => setOpen((v) => !v)}>
          {selected
            ? <><span className="av" style={{ background: hueFor(selected.email) }}>{initials(selected.name || selected.email)}</span><span className="ap-nm">{selected.name || selected.email}</span></>
            : <span className="muted">{t("webmail.kanban.noAssignee")}</span>}
          <span className="grow" /><IcChevron size={15} />
        </button>
        {open && (
          <div className="assignee-menu">
            <input className="assignee-search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("webmail.kanban.searchPeople")} />
            {meId && list.some((p) => p.id === meId) && <button type="button" className="assignee-me" onClick={() => pick(meId)}>{t("webmail.kanban.assignToMe")}</button>}
            <div className="assignee-list">
              {value && <button type="button" className="ap-row" onClick={() => pick("")}><span className="av none">—</span><span className="nm">{t("webmail.kanban.noAssignee")}</span></button>}
              {filtered.map((p) => (
                <button type="button" key={p.id} className={"ap-row" + (p.id === value ? " on" : "")} onClick={() => pick(p.id)}>
                  <span className="av" style={{ background: hueFor(p.email) }}>{initials(p.name || p.email)}</span>
                  <span className="nm">{p.name || p.email}{p.id === meId && <em> ({t("webmail.kanban.you")})</em>}</span>
                  <span className="em">{p.email}</span>
                </button>
              ))}
              {filtered.length === 0 && <div className="empty" style={{ padding: 14 }}>{t("webmail.kanban.noPeople")}</div>}
            </div>
          </div>
        )}
      </div>
    </label>
  );
}

// "+ Add" picker with SEARCH — reuses the AssigneePicker look (input + list with avatar/
// subtitle). Used to add assignees (colleagues) and dependencies (issues), where there can be
// many and the native <select> doesn't scale. Closes on pick.
type AddOption = { id: string; title: string; subtitle?: string; hueKey?: string; avatar?: boolean };
export function SearchAddPicker({ triggerLabel, searchPlaceholder, emptyLabel, options, onPick }: {
  triggerLabel: string; searchPlaceholder: string; emptyLabel: string; options: AddOption[]; onPick: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const term = q.trim().toLowerCase();
  const filtered = (term ? options.filter((o) => o.title.toLowerCase().includes(term) || (o.subtitle || "").toLowerCase().includes(term)) : options).slice(0, 20);
  const pick = (id: string) => { onPick(id); setOpen(false); setQ(""); };
  return (
    <div className="assignee-picker tk-addpick">
      <button type="button" className="tk-add-trigger" onClick={() => setOpen((v) => !v)}>
        {triggerLabel}<IcChevron size={14} />
      </button>
      {open && (
        <div className="assignee-menu">
          <input className="assignee-search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={searchPlaceholder} />
          <div className="assignee-list">
            {filtered.map((o) => (
              <button type="button" key={o.id} className="ap-row" onClick={() => pick(o.id)}>
                {o.avatar && <span className="av" style={{ background: hueFor(o.hueKey || o.title) }}>{initials(o.title)}</span>}
                <span className="nm">{o.title}</span>
                {o.subtitle && <span className="em">{o.subtitle}</span>}
              </button>
            ))}
            {filtered.length === 0 && <div className="empty" style={{ padding: 14 }}>{emptyLabel}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

// Card label linked to the tenant's catalog: pick an existing one (with color) or create a new one.
export function LabelPicker({ value, onChange, labels }: { value: string; onChange: (v: string) => void; labels: LabelType[] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [color, setColor] = useState(TASK_COLORS[0]);
  const create = useMutation({
    mutationFn: () => backend.createLabel(name.trim(), color),
    onSuccess: (l) => { qc.invalidateQueries({ queryKey: ["labels"] }); onChange(l.name); setCreating(false); setName(""); },
    onError: (e) => toast((e as Error).message),
  });
  const cur = labels.find((l) => l.name === value);
  return (
    <label>{t("webmail.kanban.label")}
      {creating ? (
        <div className="lbl-new">
          <input autoFocus value={name} placeholder={t("webmail.kanban.labelName")} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) create.mutate(); if (e.key === "Escape") setCreating(false); }} />
          <div className="lbl-colors">
            {TASK_COLORS.map((c) => <button type="button" key={c} className={"ev-color" + (color === c ? " on" : "")} style={{ background: c }} onClick={() => setColor(c)} />)}
          </div>
          <button type="button" className="chipbtn" disabled={!name.trim() || create.isPending} onClick={() => create.mutate()}>{t("webmail.kanban.add")}</button>
          <button type="button" className="chipbtn" onClick={() => setCreating(false)}>{t("common.cancel")}</button>
        </div>
      ) : (
        <SearchSelect value={value} onChange={onChange}
          placeholder={t("webmail.kanban.noLabel")} searchPlaceholder={t("webmail.kanban.searchLabel")} emptyLabel={t("webmail.kanban.noLabel")}
          options={[
            // current label outside the catalog (legacy text): stays selectable
            ...(value && !cur ? [{ id: value, label: value }] : []),
            ...labels.map((l) => ({ id: l.name, label: l.name, dot: l.color })),
          ]}
          footer={<button type="button" className="ap-row" onClick={() => setCreating(true)}><IcPlus size={13} /> <span className="nm">{t("webmail.kanban.newLabel")}</span></button>} />
      )}
    </label>
  );
}

// Single-value picker with SEARCH (reuses the AssigneePicker look). For fields that can have
// many options (contacts, labels), where the native <select> doesn't scale. `footer` allows extra
// actions in the list (e.g. "+ new label").
type SelOption = { id: string; label: string; sub?: string; dot?: string };
function SearchSelect({ value, options, onChange, placeholder, searchPlaceholder, emptyLabel, footer }: {
  value: string; options: SelOption[]; onChange: (id: string) => void;
  placeholder: string; searchPlaceholder: string; emptyLabel?: string; footer?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const cur = options.find((o) => o.id === value);
  const term = q.trim().toLowerCase();
  const filtered = (term ? options.filter((o) => o.label.toLowerCase().includes(term) || (o.sub || "").toLowerCase().includes(term)) : options).slice(0, 30);
  const pick = (id: string) => { onChange(id); setOpen(false); setQ(""); };
  return (
    <div className="assignee-picker">
      <button type="button" className="assignee-current" onClick={() => setOpen((v) => !v)}>
        {cur ? <>{cur.dot && <span className="lbl-dot" style={{ background: cur.dot }} />}<span className="ap-nm">{cur.label}</span></> : <span className="muted">{placeholder}</span>}
        <span className="grow" /><IcChevron size={15} />
      </button>
      {open && (
        <div className="assignee-menu">
          <input className="assignee-search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={searchPlaceholder} />
          <div className="assignee-list">
            {value && <button type="button" className="ap-row" onClick={() => pick("")}><span className="nm">{placeholder}</span></button>}
            {filtered.map((o) => (
              <button type="button" key={o.id} className={"ap-row" + (o.id === value ? " on" : "")} onClick={() => pick(o.id)}>
                {o.dot && <span className="lbl-dot" style={{ background: o.dot }} />}
                <span className="nm">{o.label}</span>{o.sub && <span className="em">{o.sub}</span>}
              </button>
            ))}
            {filtered.length === 0 && <div className="empty" style={{ padding: 14 }}>{emptyLabel}</div>}
            {footer}
          </div>
        </div>
      )}
    </div>
  );
}

// Links the task to a contact — SEARCH (there can be thousands). The backend revalidates (only visible contacts).
export function ContactPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["contacts"], queryFn: () => contactsApi.list(), retry: false });
  return (
    <label>{t("crm.linkContact")}
      <SearchSelect value={value} onChange={onChange}
        placeholder={t("crm.noContact")} searchPlaceholder={t("crm.searchContact")} emptyLabel={t("crm.noContact")}
        options={(q.data ?? []).map((c) => ({ id: c.id, label: c.name, sub: c.email ?? undefined }))} />
    </label>
  );
}
