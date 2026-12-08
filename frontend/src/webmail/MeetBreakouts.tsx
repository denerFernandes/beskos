import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { backend, type BreakoutSession } from "./backend";
import { toast } from "./toast";
import { Switch } from "./Switch";

// BreakoutBar: banner at the top of the call. Whoever was assigned to a room sees "Join your room";
// whoever is already in a breakout sees "Return to main room". If the host closes everything (empty list)
// while the user is in a breakout, they return to the main room automatically.
export function BreakoutBar({ meetingId, myId, inBreakout, onJoin, onReturn }: {
  meetingId: string; myId: string; inBreakout: BreakoutSession | null;
  onJoin: (b: BreakoutSession) => void; onReturn: () => void;
}) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ["meet-breakouts", meetingId],
    queryFn: () => backend.meetBreakouts(meetingId),
    refetchInterval: 4000, retry: false,
  });
  const rooms = q.data?.breakouts ?? [];
  const mine = rooms.find((b) => b.members.includes(myId));

  // Host closed the breakouts while I was in one -> I return to the main room automatically.
  useEffect(() => {
    if (inBreakout && rooms.length === 0 && q.isFetched) onReturn();
  }, [inBreakout, rooms.length, q.isFetched, onReturn]);

  const join = useMutation({
    mutationFn: (bid: string) => backend.meetBreakoutToken(meetingId, bid),
    onSuccess: (s) => onJoin(s),
    onError: (e) => toast((e as Error).message),
  });

  if (inBreakout) {
    return (
      <div className="breakout-bar">
        <span className="bb-label">{t("meet.inBreakout", { name: inBreakout.name })}</span>
        <button className="bb-btn" onClick={onReturn}>{t("meet.returnMain")}</button>
      </div>
    );
  }
  if (!mine) return null;
  return (
    <div className="breakout-bar invite">
      <span className="bb-label">{t("meet.breakoutInvite", { name: mine.name })}</span>
      <button className="bb-btn" disabled={join.isPending} onClick={() => join.mutate(mine.id)}>{t("meet.joinBreakout")}</button>
    </div>
  );
}

// BreakoutPanel (host): creates N rooms (with round-robin auto-distribution of those present), lists the
// rooms + member count, and closes everything. (Manual assignment exists in the backend; the UI uses auto.)
export function BreakoutPanel({ meetingId }: { meetingId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [count, setCount] = useState(2);
  const [auto, setAuto] = useState(true);
  const q = useQuery({ queryKey: ["meet-breakouts", meetingId], queryFn: () => backend.meetBreakouts(meetingId), retry: false });
  const rooms = q.data?.breakouts ?? [];
  const refresh = () => qc.invalidateQueries({ queryKey: ["meet-breakouts", meetingId] });
  const create = useMutation({
    mutationFn: () => backend.meetCreateBreakouts(meetingId, count, auto),
    onSuccess: () => { refresh(); toast(t("meet.breakoutsCreated")); },
    onError: (e) => toast((e as Error).message),
  });
  const close = useMutation({
    mutationFn: () => backend.meetCloseBreakouts(meetingId),
    onSuccess: () => { refresh(); toast(t("meet.breakoutsClosed")); },
    onError: (e) => toast((e as Error).message),
  });
  return (
    <div className="breakout-panel">
      {rooms.length === 0 ? (
        <div className="bp-create">
          <p className="bp-hint">{t("meet.breakoutsHint")}</p>
          <div className="bp-row">
            <span>{t("meet.breakoutCount")}</span>
            <input type="number" min={1} max={20} value={count} onChange={(e) => setCount(Math.max(1, Math.min(20, Number(e.target.value) || 1)))} />
          </div>
          <div className="bp-row">
            <span>{t("meet.breakoutAuto")}</span>
            <Switch checked={auto} onChange={setAuto} label={t("meet.breakoutAuto")} />
          </div>
          <button className="bp-btn" disabled={create.isPending} onClick={() => create.mutate()}>{t("meet.createBreakouts")}</button>
        </div>
      ) : (
        <>
          <div className="bp-rooms">
            {rooms.map((b) => (
              <div key={b.id} className="bp-room">
                <b>{b.name}</b>
                <span className="bp-count">{t("meet.breakoutMembers", { n: b.members.length })}</span>
              </div>
            ))}
          </div>
          <button className="bp-btn danger" disabled={close.isPending} onClick={() => close.mutate()}>{t("meet.closeBreakouts")}</button>
        </>
      )}
    </div>
  );
}

