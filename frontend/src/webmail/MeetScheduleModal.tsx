import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation } from "@tanstack/react-query";
import { backend, type Meeting } from "./backend";
import { InviteePicker, type Invitee } from "./InviteePicker";
import { toast } from "./toast";
import "./meet.css";

// Schedule a meeting, or edit/reschedule one (title and time).
export function ScheduleModal({ onClose, onDone, edit }: { onClose: () => void; onDone: () => void; edit?: Meeting }) {
  const { t } = useTranslation();
  const pad = (n: number) => String(n).padStart(2, "0");
  const initD = edit?.scheduled_start ? new Date(edit.scheduled_start) : null;
  const initE = edit?.scheduled_end ? new Date(edit.scheduled_end) : null;
  const [title, setTitle] = useState(edit?.title ?? "");
  const [date, setDate] = useState(initD ? `${initD.getFullYear()}-${pad(initD.getMonth() + 1)}-${pad(initD.getDate())}` : "");
  const [start, setStart] = useState(initD ? `${pad(initD.getHours())}:${pad(initD.getMinutes())}` : "09:00");
  const [end, setEnd] = useState(initE ? `${pad(initE.getHours())}:${pad(initE.getMinutes())}` : "10:00");
  // Guests use the shared pattern (colleagues + contacts + external email).
  const [guests, setGuests] = useState<Invitee[]>([]);
  const invitees = guests.map((g) => g.email);
  const [access, setAccess] = useState<"public" | "approval">("approval");
  // The end must come after the start (same day; "HH:MM" strings compare in time order).
  const badTime = !!start && !!end && end <= start;
  const create = useMutation({
    mutationFn: () => {
      const s = date ? new Date(`${date}T${start}`).toISOString() : "";
      const e = date ? new Date(`${date}T${end}`).toISOString() : "";
      if (edit) return backend.meetUpdate(edit.id, { title: title.trim(), scheduled_start: s, scheduled_end: e });
      return backend.meetCreate({ title: title.trim(), scheduled_start: s, scheduled_end: e, participants: invitees, add_to_calendar: true, access });
    },
    onSuccess: () => { toast(t(edit ? "meet.updated" : "meet.scheduled")); onDone(); },
    onError: (e) => toast((e as Error).message),
  });

  return (
    <div className="tk-bg open" onMouseDown={onClose}>
      <div className="tk" onMouseDown={(e) => e.stopPropagation()} style={{ width: 480 }}>
        <header><span>{edit ? t("meet.editMeeting") : t("meet.schedule")}</span><button className="ib" title={t("common.close")} onClick={onClose}>✕</button></header>
        <div className="body meet-form">
          <label>{t("meet.fTitle")}<input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("meet.fTitlePh")} /></label>
          <div className="row3">
            <label>{t("meet.fDate")}<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
            <label>{t("meet.fStart")}<input type="time" value={start} onChange={(e) => setStart(e.target.value)} /></label>
            <label>{t("meet.fEnd")}<input type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
          </div>
          {badTime && <p className="meet-form-hint" role="alert">{t("meet.endBeforeStart")}</p>}
          {!edit && <label>{t("meet.fAccess")}
            <div className="access-toggle wide">
              <button type="button" className={access === "public" ? "on" : ""} onClick={() => setAccess("public")}>{t("meet.accessPublic")}</button>
              <button type="button" className={access === "approval" ? "on" : ""} onClick={() => setAccess("approval")}>{t("meet.accessApproval")}</button>
            </div>
          </label>}
          {!edit && <label>{t("meet.fInvitees")}</label>}
          {!edit && <InviteePicker value={guests} onChange={setGuests} />}
        </div>
        <footer>
          <button className="chipbtn" onClick={onClose}>{t("common.cancel")}</button>
          <button className="add" disabled={!title.trim() || !date || badTime || create.isPending} onClick={() => create.mutate()}>{t(edit ? "contacts.save" : "meet.scheduleBtn")}</button>
        </footer>
      </div>
    </div>
  );
}
