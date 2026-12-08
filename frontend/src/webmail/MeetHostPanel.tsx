import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Avatar } from "./Avatar";
import { backend, type MeetControls, type RoomParticipant } from "./backend";
import { toast } from "./toast";
import { BreakoutPanel } from "./MeetBreakouts";
import { IcLogout, IcMicOff, IcStar } from "../panel/icons";

const defaultControls: MeetControls = { allow_mic: true, allow_cam: true, allow_share: true, allow_chat: true, lock_until_host: false, locked: false };

// Organizer controls (panel content). Room access and permissions belong to the owner (the backend
// filters by owner_user_id); a co-host sees the people and breakout sections only.
export function HostPanel({ meetingId, myId, initial, initialAccess, isOwner }: {
  meetingId: string; myId: string; initial?: MeetControls; initialAccess: string; isOwner: boolean;
}) {
  const { t } = useTranslation();
  const [c, setC] = useState<MeetControls>(initial ?? defaultControls);
  const [access, setAccess] = useState(initialAccess);

  // `prev` is the state before the optimistic toggle: a refused save puts it back.
  const save = useMutation({
    mutationFn: ({ next }: { next: MeetControls; prev: MeetControls }) => backend.meetControls(meetingId, next),
    onSuccess: (r) => setC(r),
    onError: (e, { prev }) => { setC(prev); toast((e as Error).message); },
  });
  const setAcc = useMutation({
    mutationFn: (a: string) => backend.meetAccess(meetingId, a),
    onSuccess: (r) => { setAccess(r.access); toast(t("meet.accessSaved")); },
    onError: (e) => toast((e as Error).message),
  });
  const toggle = (k: keyof MeetControls) => { const next = { ...c, [k]: !c[k] }; save.mutate({ next, prev: c }); setC(next); };

  const row = (k: keyof MeetControls, label: string, hint?: string) => (
    <label className="hc-row">
      <span className="hc-label">{label}{hint && <i>{hint}</i>}</span>
      <span className="switch">
        <input type="checkbox" checked={c[k]} onChange={() => toggle(k)} />
        <span className="track" />
      </span>
    </label>
  );

  // Logical order: 1) how one ENTERS (access + lock), 2) what one CAN do (media permissions),
  // 3) who is in the room, 4) splitting into breakouts.
  return (
    <>
      {isOwner && <>
        <div className="hc-sec first">{t("meet.accessSection")}</div>
        <div className="hc-access">
          {(["public", "approval"] as const).map((a) => (
            <button key={a} className={access === a ? "on" : ""} disabled={setAcc.isPending} onClick={() => setAcc.mutate(a)}>
              <b>{t(a === "public" ? "meet.accessPublic" : "meet.accessApproval")}</b>
              <i>{t(a === "public" ? "meet.accessPublicHint" : "meet.accessApprovalHint")}</i>
            </button>
          ))}
        </div>
        {row("lock_until_host", t("meet.lockUntilHost"), t("meet.lockUntilHostHint"))}
        {row("locked", t("meet.locked"), t("meet.lockedHint"))}

        <div className="hc-sec">{t("meet.permissions")}</div>
        {row("allow_mic", t("meet.allowMic"))}
        {row("allow_cam", t("meet.allowCam"))}
        {row("allow_share", t("meet.allowShare"))}
        {row("allow_chat", t("meet.allowChat"), t("meet.allowChatHint"))}
      </>}

      <div className={"hc-sec" + (isOwner ? "" : " first")}>{t("meet.people")}</div>
      <Participants meetingId={meetingId} myId={myId} isOwner={isOwner} />

      <div className="hc-sec">{t("meet.breakouts")}</div>
      <BreakoutPanel meetingId={meetingId} />
    </>
  );
}

// Guests have no account, so they cannot be promoted to co-host.
const isGuest = (p: RoomParticipant) => p.identity.startsWith("guest-");

// Who is IN THE ROOM now (LiveKit is the one who knows) + kick and mute. Nobody gets those buttons
// on the owner's row or on their own.
function Participants({ meetingId, myId, isOwner }: { meetingId: string; myId: string; isOwner: boolean }) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ["meet-participants", meetingId],
    queryFn: () => backend.meetParticipants(meetingId),
    refetchInterval: 5000, retry: false,
  });
  const kick = useMutation({
    mutationFn: (identity: string) => backend.meetKick(meetingId, identity),
    onSuccess: () => { void q.refetch(); toast(t("meet.kicked")); },
    onError: (e) => toast((e as Error).message),
  });
  const mute = useMutation({
    mutationFn: (identity: string) => backend.meetMute(meetingId, identity),
    onSuccess: () => toast(t("meet.muted")),
    onError: (e) => toast((e as Error).message),
  });
  // Promote/demote co-host — owner only. The LiveKit identity is the user's id.
  const promote = useMutation({
    mutationFn: (identity: string) => backend.meetAddCohost(meetingId, identity),
    onSuccess: () => { void q.refetch(); toast(t("meet.cohostAdded")); },
    onError: (e) => toast((e as Error).message),
  });
  const demote = useMutation({
    mutationFn: (identity: string) => backend.meetRemoveCohost(meetingId, identity),
    onSuccess: () => { void q.refetch(); toast(t("meet.cohostRemoved")); },
    onError: (e) => toast((e as Error).message),
  });
  if (q.isPending) return <p className="hc-intro">{t("meet.peopleLoading")}</p>;
  if (q.isError && !q.data) {
    return (
      <p className="hc-intro">
        {t("meet.peopleLoadFailed")}{" "}
        <button className="chipbtn" onClick={() => void q.refetch()}>{t("common.retry")}</button>
      </p>
    );
  }
  const list = q.data ?? [];
  if (list.length === 0) return <p className="hc-intro">{t("meet.noOneHere")}</p>;
  return (
    <div className="hc-people">
      {list.map((p) => (
        <div className="hc-person" key={p.identity}>
          <Avatar name={p.name} userId={p.identity} size={30} />
          <span className="nm">{p.name || p.identity.slice(0, 8)}</span>
          {p.is_host && <span className="pnl-pill muted">{t("meet.host")}</span>}
          {p.is_cohost && <span className="pnl-pill">{t("meet.cohost")}</span>}
          {!p.is_host && p.identity !== myId && <>
            <button className="ib" title={t("meet.muteOne")} disabled={mute.isPending} onClick={() => mute.mutate(p.identity)}><IcMicOff size={14} /></button>
            <button className="ib" title={t("meet.kick")} disabled={kick.isPending} onClick={() => kick.mutate(p.identity)}><IcLogout size={14} /></button>
            {isOwner && !isGuest(p) && (p.is_cohost
              ? <button className="ib on" title={t("meet.removeCohost")} disabled={demote.isPending} onClick={() => demote.mutate(p.identity)}><IcStar size={14} filled /></button>
              : <button className="ib" title={t("meet.makeCohost")} disabled={promote.isPending} onClick={() => promote.mutate(p.identity)}><IcStar size={14} /></button>)}
          </>}
        </div>
      ))}
    </div>
  );
}
