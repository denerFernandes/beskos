import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation } from "@tanstack/react-query";
import { ApiError, backend, type Recording } from "./backend";
import { toast } from "./toast";

// Record (toggle) — round button with a red dot while recording. Recording uses the tracks
// pipeline (offline GRID composition); composition layouts (speaker) would only exist in the live
// RoomComposite, which no plan uses — so no layout selector is offered that would have no effect.
// `recording` is the room's state at join time, so after a reload the host still sees the stop
// button. A start refused with `meet.recording_active` means the room is already recording.
export function RecordButton({ room, recording }: { room: string; recording: boolean }) {
  const { t } = useTranslation();
  const [on, setOn] = useState(recording);
  const checkFailed = async (id: string) => {
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 2500));
      const rec = (await backend.meetRecordings().catch(() => null))?.recordings.find((x: Recording) => x.id === id);
      if (rec?.status === "failed") { setOn(false); toast(t("meet.recFailed")); return; }
      if (rec?.status === "ready") return;
    }
  };
  const start = useMutation({
    mutationFn: () => backend.meetRecordStart(room),
    onSuccess: (d) => { setOn(true); toast(t("meet.recStarted")); void checkFailed(d.recording_id); },
    onError: (e) => {
      if (e instanceof ApiError && e.code === "meet.recording_active") { setOn(true); return; }
      toast((e as Error).message);
    },
  });
  const stop = useMutation({ mutationFn: () => backend.meetRecordStop(room), onSuccess: () => { setOn(false); toast(t("meet.recStopped")); }, onError: (e) => toast((e as Error).message) });
  const busy = start.isPending || stop.isPending;
  return (
    <button className={"meet-abtn rec" + (on ? " on" : "")} disabled={busy} title={on ? t("meet.stopRec") : t("meet.record")}
      aria-label={on ? t("meet.stopRec") : t("meet.record")} onClick={() => (on ? stop : start).mutate()}>
      <span className="rec-dot" />
    </button>
  );
}
