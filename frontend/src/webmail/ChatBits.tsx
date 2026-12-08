import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { openRoom } from "./MeetRoom";
import { IcVideo, IcPhone } from "../panel/icons";
import { quickTimes } from "./chatUtils";
import { parseFutureDateTime, toLocalInputValue } from "./scheduleTime";

// Closes a popup on Esc while it is open.
export function useEscape(active: boolean, onClose: () => void) {
  useEffect(() => {
    if (!active) return;
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", h);
    return () => document.removeEventListener("keydown", h);
  }, [active, onClose]);
}

// Invisible full-screen layer behind a popup: a click or tap outside closes it.
export function MenuBackdrop({ onClose }: { onClose: () => void }) {
  return <div className="menu-backdrop" onMouseDown={onClose} />;
}

// Opens upward by default; flips downward when the top of the scroll area would clip it.
export function TimeMenu({ onPick, onClose }: { onPick: (d: Date) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const [down, setDown] = useState(false);
  const [custom, setCustom] = useState(false);
  useEscape(true, onClose);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const bound = el.closest(".chat-msgs")?.getBoundingClientRect().top ?? 0;
    if (el.getBoundingClientRect().top < bound) setDown(true);
  }, []);
  return (
    <>
      <MenuBackdrop onClose={onClose} />
      <div ref={ref} className={"time-menu" + (down ? " down" : "")}>
        {quickTimes(t).map((o) => (
          <button key={o.label} onMouseDown={(e) => { e.preventDefault(); onPick(o.date); }}>{o.label}</button>
        ))}
        {custom
          ? <CustomTime onPick={onPick} />
          : <button onClick={() => setCustom(true)}>{t("chat.sched.custom")}</button>}
      </div>
    </>
  );
}

// Native date-time picker, validated to be in the future before it is handed on.
function CustomTime({ onPick }: { onPick: (d: Date) => void }) {
  const { t } = useTranslation();
  const [value, setValue] = useState("");
  const [bad, setBad] = useState(false);
  const submit = () => {
    const d = parseFutureDateTime(value);
    if (d) onPick(d); else setBad(true);
  };
  return (
    <div className="sched-custom">
      <input type="datetime-local" autoFocus aria-label={t("chat.sched.customLabel")} min={toLocalInputValue(new Date())} value={value}
        onChange={(e) => { setValue(e.target.value); setBad(false); }}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } }} />
      <button className="chipbtn" disabled={!value} onClick={submit}>{t("chat.sched.customDo")}</button>
      {bad && <span className="err" role="alert">{t("chat.sched.customPast")}</span>}
    </div>
  );
}

export function BookmarkIcon({ filled, size = 13 }: { filled?: boolean; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" aria-hidden><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1Z" /></svg>;
}

// Call card: shows who started it and a button to join the Meet room (LiveKit).
export function CallCard({ call, author }: { call: { mode: "video" | "audio"; room: string }; author: string }) {
  const { t } = useTranslation();
  return (
    <div className="call-card">
      <span className="call-ic">{call.mode === "video" ? <IcVideo size={18} /> : <IcPhone size={17} />}</span>
      <div className="call-info">
        <b>{t(call.mode === "video" ? "chat.videoCallStarted" : "chat.audioCallStarted")}</b>
        <span>{t("chat.callBy", { name: author })}</span>
      </div>
      <button className="call-join" onClick={() => openRoom(call.room, call.mode === "audio")}>{t("chat.joinCall")}</button>
    </div>
  );
}
