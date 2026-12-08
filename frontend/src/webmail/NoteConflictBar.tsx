import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Spinner } from "./Spinner";
import "./notes.css";

// Shown when a save was refused because someone else changed the note in the meantime. Nothing is
// saved until the user picks a version.
export function NoteConflictBar({ onKeepMine, onTakeTheirs }: {
  onKeepMine: () => Promise<void>;
  onTakeTheirs: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const run = (fn: () => Promise<void>) => async () => {
    setBusy(true);
    try { await fn(); } finally { setBusy(false); }
  };
  return (
    <div className="notes-conflict" role="alert">
      <span>{t("notes.conflict")}</span>
      {busy && <Spinner size={13} />}
      <button className="chipbtn" disabled={busy} onClick={run(onTakeTheirs)}>{t("notes.loadLatest")}</button>
      <button className="chipbtn" disabled={busy} onClick={run(onKeepMine)}>{t("notes.keepMine")}</button>
    </div>
  );
}
