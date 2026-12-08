import type { JSX } from "react";
import { useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { backend, type Meeting, type RsvpStatus, type Recording } from "./backend";
import { openRoom } from "./MeetRoom";
import { ScheduleModal } from "./MeetScheduleModal";
import { InlineConfirm } from "./InlineConfirm";
import { roomFromCode } from "./meetCode";
import { toast } from "./toast";
import { MeetAgenda, useAgendaNav, agendaLabel } from "./MeetAgenda";
import { IcVideo, IcPlus, IcCalendar, IcCheck, IcX, IcUsers, IcList, IcDownload, IcTrash, IcChevron, IcLink } from "../panel/icons";
import { publicUrl } from "../apiBase";

// Meet: home with upcoming meetings (scheduled/invited) and past ones (duration/date), RSVP and
// scheduling. The call uses LiveKit's ready-made component (grid/mute/camera/screen/leave).
export function MeetView({ roomParam, meetingParam }: {
  roomParam?: string;
  /** Meeting to open (/mail/meet/m/<id>) — the invite's destination. Shows the detail card; joining is the clicker's choice. */
  meetingParam?: string;
}) {
  const { t, i18n } = useTranslation();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [code, setCode] = useState("");
  const [schedule, setSchedule] = useState(false);
  const [editMeeting, setEditMeeting] = useState<Meeting | null>(null);
  const [detail, setDetail] = useState<Meeting | null>(null);
  const [newAccess, setNewAccess] = useState<"public" | "approval">("approval");
  const ag = useAgendaNav();

  const [playing, setPlaying] = useState<Recording | null>(null);
  // SERVER-SIDE pagination: each section requests only its own page; the full list (meetList)
  // is used only by the day/week/month agenda.
  const PER = 6;
  const [upPage, setUpPage] = useState(1);
  const [pastPage, setPastPage] = useState(1);
  const [recPage, setRecPage] = useState(1);
  const list = useQuery({ queryKey: ["meetings"], queryFn: () => backend.meetList(), retry: false, enabled: ag.view !== "list" || !!meetingParam });
  const upQ = useQuery({ queryKey: ["meetings", "upcoming", upPage], queryFn: () => backend.meetListPage("upcoming", upPage, PER), retry: false });
  const pastQ = useQuery({ queryKey: ["meetings", "past", pastPage], queryFn: () => backend.meetListPage("past", pastPage, PER), retry: false });
  const recs = useQuery({ queryKey: ["recordings", recPage], queryFn: () => backend.meetRecordings(recPage, PER), retry: false });
  const autojoined = useRef<string | null>(null);
  // Create a meeting: the backend creates the room and we open its dedicated window.
  const join = useMutation({
    mutationFn: ({ room, access }: { room?: string; access?: string }) => backend.meetJoin(room, access),
    onSuccess: (s) => { openRoom(s.room); qc.invalidateQueries({ queryKey: ["meetings"] }); },
    onError: (e) => toast((e as Error).message),
  });

  // Old link /mail/meet/<room>: opens the room's window and returns to the Meet home.
  useEffect(() => {
    if (roomParam && autojoined.current !== roomParam) {
      autojoined.current = roomParam;
      openRoom(roomParam);
      nav("/mail/meet", { replace: true });
    }
  }, [roomParam, nav]);

  // /mail/meet/m/<id>: the meeting invite's destination. Opens the detail card as soon as the list arrives.
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!meetingParam || opened.current === meetingParam) return;
    const m = (list.data?.meetings ?? []).find((x) => x.id === meetingParam);
    if (!m) return; // still loading (or canceled meeting): does nothing
    opened.current = meetingParam;
    setDetail(m);
  }, [meetingParam, list.data]);

  const meetings = list.data?.meetings ?? []; // agenda
  const upcoming = upQ.data?.meetings ?? [];
  const past = pastQ.data?.meetings ?? [];

  return (
    <div className="meet-home">
      <div className="meet-wrap">
        <header className="meet-head">
          <div className="meet-badge sm"><IcVideo size={22} /></div>
          <div className="grow"><h1>{t("meet.title")}</h1><p>{t("meet.subtitle")}</p></div>
        </header>

        <div className="meet-bar">
          <button className="meet-new" disabled={join.isPending} onClick={() => join.mutate({ access: newAccess })}><IcPlus size={17} /> {t("meet.newMeeting")}</button>
          <div className="access-toggle" title={t("meet.accessHint")}>
            <button className={newAccess === "public" ? "on" : ""} onClick={() => setNewAccess("public")}>{t("meet.accessPublic")}</button>
            <button className={newAccess === "approval" ? "on" : ""} onClick={() => setNewAccess("approval")}>{t("meet.accessApproval")}</button>
          </div>
          <button className="chipbtn" onClick={() => setSchedule(true)}><IcCalendar size={15} /> {t("meet.schedule")}</button>
          <div className="meet-join">
            <input value={code} placeholder={t("meet.codePlaceholder")} onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && roomFromCode(code)) openRoom(roomFromCode(code)); }} />
            <button className="chipbtn" disabled={!roomFromCode(code)} onClick={() => openRoom(roomFromCode(code))}>{t("meet.join")}</button>
          </div>
        </div>

        <div className="ag-toolbar">
          <div className="ag-views">
            {(["list", "day", "week", "month"] as const).map((v) => (
              <button key={v} className={ag.view === v ? "on" : ""} onClick={() => ag.setView(v)}>
                {v === "list" ? <IcList size={15} /> : t("meet.view_" + v)}
              </button>
            ))}
          </div>
          {ag.view !== "list" && (
            <div className="ag-nav">
              <button onClick={() => ag.step(-1)}>‹</button>
              <button className="today" onClick={() => ag.setCursor(new Date())}>{t("meet.today")}</button>
              <button onClick={() => ag.step(1)}>›</button>
              <span className="ag-label">{agendaLabel(ag.view, ag.cursor, i18n.language)}</span>
            </div>
          )}
        </div>

        {ag.view === "list" ? (
          <>
            <section className="meet-sec">
              <div className="meet-sec-h"><h2>{t("meet.upcoming")}</h2><Pager page={upPage} total={upQ.data?.total ?? 0} per={PER} onPage={setUpPage} /></div>
              {upQ.isPending ? <div className="meet-empty">{t("meet.loadingList")}</div>
                : upQ.isError ? <LoadError error={upQ.error} onRetry={() => void upQ.refetch()} />
                : upcoming.length === 0 ? <div className="meet-empty">{t("meet.noUpcoming")}</div>
                : upcoming.map((m) => <MeetingCard key={m.id} m={m} onJoin={() => openRoom(m.room)} />)}
            </section>
            {((pastQ.data?.total ?? 0) > 0 || pastQ.isError) && (
              <section className="meet-sec">
                <div className="meet-sec-h"><h2>{t("meet.past")}</h2><Pager page={pastPage} total={pastQ.data?.total ?? 0} per={PER} onPage={setPastPage} /></div>
                {pastQ.isError ? <LoadError error={pastQ.error} onRetry={() => void pastQ.refetch()} />
                  : past.map((m) => <MeetingCard key={m.id} m={m} past onJoin={() => openRoom(m.room)} />)}
              </section>
            )}
            {((recs.data?.total ?? 0) > 0 || recs.isError) && (
              <section className="meet-sec">
                <div className="meet-sec-h"><h2>{t("meet.recordings")}</h2><Pager page={recPage} total={recs.data?.total ?? 0} per={PER} onPage={setRecPage} /></div>
                {recs.isError ? <LoadError error={recs.error} onRetry={() => void recs.refetch()} />
                  : (recs.data?.recordings ?? []).map((rc) => <RecordingRow key={rc.id} rc={rc} onPlay={() => setPlaying(rc)} />)}
              </section>
            )}
          </>
        ) : (
          <MeetAgenda meetings={meetings} view={ag.view} cursor={ag.cursor} onOpen={setDetail} />
        )}
      </div>
      {schedule && <ScheduleModal onClose={() => setSchedule(false)} onDone={() => { setSchedule(false); qc.invalidateQueries({ queryKey: ["meetings"] }); }} />}
      {editMeeting && <ScheduleModal edit={editMeeting} onClose={() => setEditMeeting(null)} onDone={() => { setEditMeeting(null); qc.invalidateQueries({ queryKey: ["meetings"] }); }} />}
      {detail && <MeetingDetail m={detail} onClose={() => setDetail(null)} onJoin={() => { openRoom(detail.room); setDetail(null); }} />}
      {playing && <PlayModal rc={playing} onClose={() => setPlaying(null)} />}
    </div>
  );

  // A section whose list failed to load: the server's (translated) reason and a retry, so it never
  // reads as an empty list.
  function LoadError({ error, onRetry }: { error: Error; onRetry: () => void }) {
    return (
      <div className="meet-empty">
        {error.message}{" "}
        <button className="chipbtn" onClick={onRetry}>{t("common.retry")}</button>
      </div>
    );
  }

  // Compact section pager (‹ x-y of N ›) — same design as the mail pager.
  function Pager({ page, total, per, onPage }: { page: number; total: number; per: number; onPage: (p: number) => void }) {
    if (total <= per) return null;
    const last = Math.ceil(total / per);
    const a = (page - 1) * per + 1, b = Math.min(page * per, total);
    return (
      <div className="pager">
        <span className="rng">{t("webmail.pageRange", { from: a, to: b, total })}</span>
        <button className="ib" title={t("common.prevPage")} disabled={page <= 1} onClick={() => onPage(page - 1)}><IcChevron size={14} className="left" /></button>
        <button className="ib" title={t("common.nextPage")} disabled={page >= last} onClick={() => onPage(page + 1)}><IcChevron size={14} className="right" /></button>
      </div>
    );
  }

  function RecordingRow({ rc, onPlay }: { rc: Recording; onPlay: () => void }) {
    const dur = rc.duration_seconds ? fmtDuration(rc.duration_seconds) : "";
    const [confirming, setConfirming] = useState(false);
    const del = useMutation({
      mutationFn: () => backend.meetRecordingDelete(rc.id),
      onSuccess: () => { qc.invalidateQueries({ queryKey: ["recordings"] }); toast(t("meet.recDeleted")); },
      onError: (e) => toast((e as Error).message),
    });
    return (
      <div className="meet-card">
        <div className="mc-main">
          <div className="mc-title"><span className="rec-dot" /> {rc.room_name}{rc.status !== "ready" && <span className="mc-live">{t("meet.rec_" + rc.status)}</span>}</div>
          <div className="mc-meta">
            <span><IcCalendar size={13} /> {new Date(rc.started_at).toLocaleString(i18n.language, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
            {dur && <span className="mc-dur">{dur}</span>}
          </div>
        </div>
        <div className="mc-actions">
          {rc.status === "ready" && <button className="mc-join" onClick={onPlay}><IcVideo size={15} /> {t("meet.play")}</button>}
          {rc.status === "ready" && <a className="mc-cancel" href={backend.recordingPlayUrl(rc.id)} download><IcDownload size={13} /> {t("files.download")}</a>}
          {!confirming && <button className="mc-cancel" disabled={del.isPending} onClick={() => setConfirming(true)}><IcTrash size={13} /> {t("meet.recDelete")}</button>}
        </div>
        {confirming && (
          <InlineConfirm question={t("meet.recDeleteConfirm")} actionLabel={t("meet.recDelete")} busy={del.isPending}
            onConfirm={() => del.mutate(undefined, { onSettled: () => setConfirming(false) })} onCancel={() => setConfirming(false)} />
        )}
      </div>
    );
  }

  function fmtWhen(m: Meeting): string {
    const iso = m.scheduled_start ?? m.actual_start;
    if (!iso) return t("meet.instant");
    return new Date(iso).toLocaleString(i18n.language, { weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  }
  function fmtDuration(sec: number): string {
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
    return h > 0 ? `${h}h ${m}min` : `${m}min`;
  }

  function MeetingCard({ m, past, onJoin }: { m: Meeting; past?: boolean; onJoin: () => void }) {
    const confirmed = m.participants.filter((p) => p.rsvp === "accepted").length;
    const [confirming, setConfirming] = useState(false);
    const cancel = useMutation({
      mutationFn: () => backend.meetCancel(m.id),
      onSuccess: () => { qc.invalidateQueries({ queryKey: ["meetings"] }); toast(t("meet.canceled")); },
      onError: (e) => toast((e as Error).message),
      onSettled: () => setConfirming(false),
    });
    return (
      <div className={"meet-card" + (past ? " past" : "")}>
        <div className="mc-main">
          <div className="mc-title">{m.title}{m.status === "live" && <span className="mc-live">● {t("meet.live")}</span>}</div>
          <div className="mc-meta">
            <span><IcCalendar size={13} /> {fmtWhen(m)}</span>
            {past && m.duration_seconds != null && <span className="mc-dur">{fmtDuration(m.duration_seconds)}</span>}
            <span><IcUsers size={13} /> {t("meet.confirmedOf", { confirmed, total: m.participants.length })}</span>
          </div>
          <div className="mc-people">
            {m.participants.slice(0, 6).map((p) => (
              <span key={p.email} className={"mc-av rsvp-" + p.rsvp} title={`${p.email} · ${t("meet.rsvp_" + p.rsvp)}${m.is_owner && !p.notified ? " · " + t("meet.notNotified") : ""}`}>
                {p.email.slice(0, 2).toUpperCase()}
                {m.is_owner && p.notified && <i className="mc-notif" title={t("meet.notified")} />}
              </span>
            ))}
          </div>
        </div>
        <div className="mc-actions">
          {!past && m.status !== "canceled" && <button className="mc-join" onClick={onJoin}><IcVideo size={15} /> {t("meet.enter")}</button>}
          {!past && !m.is_owner && <RsvpButtons m={m} />}
          {!past && m.is_owner && m.scheduled_start && <button className="mc-cancel" onClick={() => setEditMeeting(m)}>{t("meet.edit")}</button>}
          {!past && m.is_owner && !confirming && <button className="mc-cancel" onClick={() => setConfirming(true)}>{t("meet.cancel")}</button>}
        </div>
        {confirming && (
          <InlineConfirm question={t("meet.cancelConfirm")} actionLabel={t("meet.cancelMeeting")} busy={cancel.isPending}
            onConfirm={() => cancel.mutate()} onCancel={() => setConfirming(false)} />
        )}
      </div>
    );
  }

  function RsvpButtons({ m }: { m: Meeting }) {
    const rsvp = useMutation({ mutationFn: (s: RsvpStatus) => backend.meetRSVP(m.id, s), onSuccess: () => qc.invalidateQueries({ queryKey: ["meetings"] }), onError: (e) => toast((e as Error).message) });
    const opt = (s: RsvpStatus, label: string, icon: JSX.Element) => (
      <button className={"rsvp-btn " + s + (m.my_rsvp === s ? " on" : "")} onClick={() => rsvp.mutate(s)} title={label}>{icon}<span>{label}</span></button>
    );
    return (
      <div className="rsvp-group">
        {opt("accepted", t("meet.accept"), <IcCheck size={14} />)}
        {opt("tentative", t("meet.maybe"), <span className="q">?</span>)}
        {opt("declined", t("meet.decline"), <IcX size={14} />)}
      </div>
    );
  }

  // Meeting detail (opened by clicking an agenda block): participants, who confirmed/
  // was notified, join, RSVP (guest), and cancel (owner).
  function MeetingDetail({ m, onClose, onJoin }: { m: Meeting; onClose: () => void; onJoin: () => void }) {
    const [confirming, setConfirming] = useState(false);
    const cancel = useMutation({
      mutationFn: () => backend.meetCancel(m.id),
      onSuccess: () => { qc.invalidateQueries({ queryKey: ["meetings"] }); toast(t("meet.canceled")); onClose(); },
      onError: (e) => { setConfirming(false); toast((e as Error).message); },
    });
    return (
      <div className="tk-bg open" onMouseDown={onClose}>
        <div className="tk" onMouseDown={(e) => e.stopPropagation()} style={{ width: 440 }}>
          <header><span>{m.title}</span><button className="ib" title={t("common.close")} onClick={onClose}>✕</button></header>
          <div className="body">
            <div className="md-when"><IcCalendar size={15} /> {fmtWhen(m)}</div>
            <p className="dv-sec" style={{ margin: "12px 0 8px" }}>{t("meet.guests")}</p>
            {m.participants.map((p) => (
              <div className="md-part" key={p.email}>
                <span className={"mc-av rsvp-" + p.rsvp}>{p.email.slice(0, 2).toUpperCase()}</span>
                <span className="grow">{p.email}{p.role === "host" ? " · " + t("meet.host") : ""}</span>
                <span className={"md-rsvp " + p.rsvp}>{t("meet.rsvp_" + p.rsvp)}</span>
                {m.is_owner && <span className={"md-notif" + (p.notified ? " on" : "")}>{p.notified ? t("meet.notified") : t("meet.notNotified")}</span>}
              </div>
            ))}
          </div>
          {confirming && (
            <InlineConfirm question={t("meet.cancelConfirm")} actionLabel={t("meet.cancelMeeting")} busy={cancel.isPending}
              onConfirm={() => cancel.mutate()} onCancel={() => setConfirming(false)} />
          )}
          <footer>
            {m.status !== "canceled" && <CopyGuestLink room={m.room} />}
            {m.is_owner && m.status !== "canceled" && !confirming && <button className="mc-cancel" onClick={() => setConfirming(true)}>{t("meet.cancel")}</button>}
            {!m.is_owner && <RsvpButtons m={m} />}
            {/* A canceled meeting is not a room: the server refuses the join for everyone. */}
            {m.status === "canceled"
              ? <span className="md-rsvp declined">{t("meet.canceled")}</span>
              : <button className="add" onClick={onJoin}>{t("meet.enter")}</button>}
          </footer>
        </div>
      </div>
    );
  }
}



// The guest link (/j/<room>) of a scheduled meeting: it joins without an account, so it is the
// address to send to people outside the organization. The meeting sheet's own URL is not.
function CopyGuestLink({ room }: { room: string }) {
  const { t } = useTranslation();
  const link = publicUrl(`/j/${encodeURIComponent(room)}`);
  return (
    <button className="md-copy" title={link}
      onClick={() => { void navigator.clipboard?.writeText(link); toast(t("meet.linkCopied")); }}>
      <IcLink size={14} /> {t("meet.copyLink")}
    </button>
  );
}

function PlayModal({ rc, onClose }: { rc: Recording; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="viewer-full">
      <header className="editor-bar">
        <button className="chipbtn" onClick={onClose}><IcX size={15} /> {t("editor.close")}</button>
        <span className="editor-title">{rc.room_name}</span>
        <a className="chipbtn" href={backend.recordingPlayUrl(rc.id)} download><IcDownload size={15} /> {t("files.download")}</a>
      </header>
      <div className="viewer-stage">
        <video className="viewer-media" src={backend.recordingPlayUrl(rc.id)} controls autoPlay />
      </div>
    </div>
  );
}
