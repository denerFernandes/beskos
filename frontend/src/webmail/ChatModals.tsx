import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { backend, colleaguesApi, type ChatChannel, type ScheduledItem } from "./backend";
import { toast } from "./toast";
import { clashesWithGeneral } from "./chatUtils";
import { Switch } from "./Switch";
import { Avatar } from "./Avatar";
import { InlineConfirm } from "./InlineConfirm";
import { IcTrash, IcX } from "../panel/icons";

// The user's scheduled messages: a list with time + channel, with an option to cancel before sending.
export function ScheduledModal({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["chat-scheduled"], queryFn: () => backend.chatScheduled(), retry: false });
  // The conversation as the list names it: the default channel translated, a DM by its people
  // (channel_display, resolved by the server), the self-conversation as notes.
  const chansQ = useQuery({ queryKey: ["chat-channels"], queryFn: () => backend.chatChannels(), retry: false });
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const label = (s: ScheduledItem) => {
    const c = chansQ.data?.channels.find((x) => x.id === s.channel_id);
    if (c?.is_general) return `#${t("chat.generalName")}`;
    if (c?.is_self) return t("chat.panel.notesToSelf");
    if (s.channel_kind === "dm") return s.channel_display || c?.name || t("chat.panel.directMessage");
    return `#${c?.name || s.channel_name}`;
  };
  const cancel = useMutation({ mutationFn: (id: string) => backend.chatCancelScheduled(id), onSuccess: () => { setConfirmId(null); return qc.invalidateQueries({ queryKey: ["chat-scheduled"] }); }, onError: (e) => toast((e as Error).message) });
  const items = q.data ?? [];
  return (
    <div className="tk-bg open" onMouseDown={onClose}>
      <div className="tk modal-sm" onMouseDown={(e) => e.stopPropagation()}>
        <header><span>{t("chat.scheduledTitle")}</span><button className="ib" title={t("common.close")} onClick={onClose}><IcX size={15} /></button></header>
        <div className="tk-body">
          {q.isError ? <p className="desc" role="alert">{t("chat.panel.scheduledLoadError")}</p>
            : q.isLoading ? <p className="desc">…</p>
            : items.length === 0 ? <p className="desc">{t("chat.scheduledEmpty")}</p> : items.map((s) => (
            <div className="sched-row" key={s.id}>
              <div className="grow">
                <div className="sr-when"><span className="sr-chan">{label(s)}</span> · {new Date(s.send_at).toLocaleString(i18n.language, { dateStyle: "short", timeStyle: "short" })}</div>
                <div className="sr-body">{s.body || s.attachments[0]?.name}</div>
              </div>
              {confirmId === s.id
                ? <InlineConfirm question={t("chat.sched.cancelConfirm")} actionLabel={t("chat.sched.cancelDo")} busy={cancel.isPending} onConfirm={() => cancel.mutate(s.id)} onCancel={() => setConfirmId(null)} />
                : <button className="ib" title={t("chat.sched.cancel")} aria-label={t("chat.sched.cancel")} onClick={() => setConfirmId(s.id)}><IcTrash size={14} /></button>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function NewConvoModal({ mode, me, onClose, onCreated }: { mode: "channel" | "dm"; me: string; onClose: () => void; onCreated: (id: string) => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [priv, setPriv] = useState(false);     // private (invite-only, never listed)
  const [unlisted, setUnlisted] = useState(false); // public but not listed in discovery
  const [restricted, setRestricted] = useState(false); // only managers add members
  const [picked, setPicked] = useState<{ email: string; name: string }[]>([]); // DM: 1 person = DM, 2+ = group
  const orgMembers = useQuery({ queryKey: ["colleagues"], queryFn: () => colleaguesApi.list(), retry: false, enabled: mode === "dm" });
  const q = name.trim().toLowerCase();
  // Conversations are with ORGANIZATION MEMBERS (colleagues) — not external contacts, since they
  // cannot receive internal messages. Shows the list RIGHT AWAY (no name guessing needed) and
  // filters as you type. The person themself is NOT in the list: messaging yourself (the personal
  // notes space, supported by the backend) has its own explicit entry, openNotes.
  const meLower = me.toLowerCase();
  const people = mode === "dm"
    ? (orgMembers.data ?? []).filter((c) => c.email && c.email.toLowerCase() !== meLower && !picked.some((p) => p.email === c.email) && (!q || (c.name ?? "").toLowerCase().includes(q) || c.email.toLowerCase().includes(q))).slice(0, 50)
    : [];
  const addPerson = (c: { email: string; name: string }) => { setPicked((p) => [...p, { email: c.email, name: c.name || c.email }]); setName(""); };

  const create = async () => {
    try {
      if (mode === "channel") {
        if (clashesWithGeneral(name, t("chat.generalName"))) { toast(t("server.chat.name_taken")); return; }
        const c = await backend.chatCreateChannel({
          name: name.trim(), topic: topic.trim(),
          kind: priv ? "private" : "public",
          listed: !priv && !unlisted,
          add_policy: restricted ? "restricted" : "open",
        });
        onCreated(c.id);
      }
    } catch (e) { toast((e as Error).message); }
  };
  // 1 person -> regular DM; 2+ -> group DM. Reuses the channel if it already exists (dedup by dm_key).
  const startDM = async () => {
    try {
      const emails = picked.map((p) => p.email);
      const c = emails.length <= 1 ? await backend.chatOpenDM(emails[0]) : await backend.chatOpenGroupDM(emails);
      onCreated(c.id);
    } catch (e) { toast((e as Error).message); }
  };

  const openNotes = async () => {
    try { const c = await backend.chatOpenDM(me); onCreated(c.id); } catch (e) { toast((e as Error).message); }
  };

  return (
    <div className="tk-bg open" onMouseDown={onClose}>
      <div className="tk" onMouseDown={(e) => e.stopPropagation()} style={{ width: 440 }}>
        <header><span>{mode === "channel" ? t("chat.newChannel") : t("chat.newDM")}</span><button className="ib" title={t("common.close")} onClick={onClose}>✕</button></header>
        <div className="body meet-form">
          {mode === "channel" ? (
            <>
              <label>{t("chat.channelName")}<input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={t("chat.channelNamePh")} /></label>
              <label>{t("chat.topic")}<input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder={t("chat.topicPh")} /></label>
              <div className="switch-row"><span>{t("chat.private")}</span><Switch checked={priv} onChange={setPriv} label={t("chat.private")} /></div>
              {!priv && <div className="switch-row"><span>{t("chat.unlisted")}</span><Switch checked={unlisted} onChange={setUnlisted} label={t("chat.unlisted")} /></div>}
              <div className="switch-row"><span>{t("chat.restrictedAdd")}</span><Switch checked={restricted} onChange={setRestricted} label={t("chat.restrictedAdd")} /></div>
              <p className="desc">{priv ? t("chat.privateHint") : unlisted ? t("chat.unlistedHint") : t("chat.publicHint")}</p>
            </>
          ) : (
            <label>{t("chat.people")}
              {picked.length > 0 && (
                <div className="dm-chips">
                  {picked.map((p) => (
                    <span key={p.email} className="dm-chip"><Avatar name={p.name} email={p.email} size={18} className="xs" />{p.name}
                      <button className="x" title={t("common.remove")} onClick={() => setPicked((list) => list.filter((x) => x.email !== p.email))}>✕</button></span>
                  ))}
                </div>
              )}
              <div className="rcpt-in" style={{ position: "relative" }}>
                <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={t("chat.peoplePh")} />
                {people.length > 0 && (
                  <div className="rcpt-sugg inflow">
                    {people.map((c) => (
                      <button key={c.id} type="button" onMouseDown={(e) => { e.preventDefault(); addPerson({ email: c.email, name: c.name }); }}>
                        <Avatar name={c.name} email={c.email} size={28} />
                        <span className="nm">{c.name || c.email}</span><span className="em">{c.email}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {orgMembers.isError && <p className="desc" role="alert">{t("chat.panel.peopleLoadError")}</p>}
              {picked.length === 0 && <button type="button" className="chipbtn" style={{ marginTop: 8 }} onClick={() => void openNotes()}>{t("chat.panel.notesToSelf")}</button>}
              <p className="desc">{picked.length >= 2 ? t("chat.groupDMHint") : t("chat.dmHint")}</p>
            </label>
          )}
        </div>
        <footer>
          <button className="chipbtn" onClick={onClose}>{t("common.cancel")}</button>
          {mode === "channel"
            ? <button className="add" disabled={!name.trim()} onClick={create}>{t("chat.create")}</button>
            : <button className="add" disabled={picked.length === 0} onClick={startDM}>{picked.length >= 2 ? t("chat.startGroupDM") : t("chat.startDM")}</button>}
        </footer>
      </div>
    </div>
  );
}

// ForwardModal picks the destination channel to forward a message to.
// Also used by Notes to pick where to share. The title is a prop because "forward to" is not what
// someone sharing a note is doing, and a picker that says the wrong verb teaches the wrong model.
export function ForwardModal({ channels, onClose, onPick, title }: {
  channels: ChatChannel[]; onClose: () => void; onPick: (channelId: string) => void; title?: string;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const term = q.trim().toLowerCase();
  const list = channels.filter((c) => c.name.toLowerCase().includes(term));
  return (
    <div className="tk-bg open" onMouseDown={onClose}>
      <div className="tk" onMouseDown={(e) => e.stopPropagation()} style={{ width: 380 }}>
        <header><span>{title ?? t("chat.forwardTo")}</span><button className="ib" title={t("common.close")} onClick={onClose}>✕</button></header>
        <div className="body">
          <input autoFocus className="chan-filter" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("chat.searchChannel")} />
          <div className="chan-list" style={{ maxHeight: 320, overflowY: "auto", marginTop: 8 }}>
            {list.length === 0 && <div className="ann-empty" style={{ padding: 16 }}>{t("chat.noResults")}</div>}
            {list.map((c) => (
              <button key={c.id} className="fwd-target" onClick={() => onPick(c.id)}>
                <span className="hash">{c.kind === "dm" ? "@" : "#"}</span> {c.name}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
