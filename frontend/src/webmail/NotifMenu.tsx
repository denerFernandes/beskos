import { useState } from "react";
import { useTranslation } from "react-i18next";
import { IcBell, IcCheck } from "../panel/icons";
import { MenuBackdrop, useEscape } from "./ChatBits";

export type NotifPref = "all" | "mentions" | "none";
const PREFS: NotifPref[] = ["all", "mentions", "none"];

// Channel notification preference menu: marks the active option, closes on outside click and Esc.
export function NotifMenu({ pref, onPick }: { pref: NotifPref; onPick: (p: NotifPref) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  useEscape(open, close);
  return (
    <div className="notif-wrap">
      <button className={"ib" + (pref !== "all" ? " muted-on" : "")} title={t("chat.notifPref")} aria-label={t("chat.notifPref")} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}><IcBell size={17} /></button>
      {open && (
        <>
          <MenuBackdrop onClose={close} />
          <div className="notif-menu" role="menu">
            {PREFS.map((p) => (
              <button key={p} role="menuitemradio" aria-checked={pref === p} className={pref === p ? "on" : ""} onClick={() => { close(); onPick(p); }}>
                <span className="nm-check">{pref === p && <IcCheck size={13} />}</span>{t("chat.notif_" + p)}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
