import { useState } from "react";
import { useTranslation } from "react-i18next";
import { IcCalendar } from "../panel/icons";

// Formats the scheduled instant for the toast/label, in the app's language.
export function fmtWhen(d: Date, lang?: string): string {
  return new Intl.DateTimeFormat(lang, { weekday: "short", hour: "2-digit", minute: "2-digit" }).format(d);
}

// Scheduling menu: useful presets + a custom time. The presets are computed from
// now (only here, in UI code — no Date restriction). datetime-local returns local time.
export function ScheduleMenu({ onPick, onClose }: { onPick: (d: Date) => void; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const [custom, setCustom] = useState("");
  const now = new Date();

  const atHour = (dayOffset: number, h: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + dayOffset);
    d.setHours(h, 0, 0, 0);
    return d;
  };
  // Tomorrow 08:00; today/tomorrow 13:00; next Monday 08:00.
  const tomorrowAm = atHour(1, 8);
  const laterToday = now.getHours() < 12 ? atHour(0, 13) : atHour(1, 13);
  const nextMon = (() => { const d = atHour(1, 8); while (d.getDay() !== 1) d.setDate(d.getDate() + 1); return d; })();

  const presets = [
    { label: t("webmail.compose.schedTomorrowAm"), d: tomorrowAm },
    { label: t("webmail.compose.schedLater"), d: laterToday },
    { label: t("webmail.compose.schedNextMon"), d: nextMon },
  ];

  const pickCustom = () => {
    const d = new Date(custom);
    if (isNaN(d.getTime()) || d.getTime() <= Date.now()) return;
    onPick(d);
  };

  return (
    <>
      <div className="sched-backdrop" onClick={onClose} />
      <div className="sched-menu">
        <div className="sched-head"><IcCalendar size={15} /> {t("webmail.compose.scheduleSend")}</div>
        {presets.map((p) => (
          <button key={p.label} className="sched-opt" onClick={() => onPick(p.d)}>
            <span>{p.label}</span><small>{fmtWhen(p.d, i18n.language)}</small>
          </button>
        ))}
        <div className="sched-custom">
          <input type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} />
          <button className="chipbtn" disabled={!custom} onClick={pickCustom}>{t("webmail.compose.schedPick")}</button>
        </div>
      </div>
    </>
  );
}
