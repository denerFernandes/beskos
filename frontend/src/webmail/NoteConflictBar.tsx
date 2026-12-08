import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Spinner } from "./Spinner";
import "./notes.css";

// Shown when a save was refused because someone else changed the note in the meantime. Nothing is
// saved until the user picks a version. fromDraft: the refused edit is a draft kept on this device
// from an earlier visit to the note.
export function NoteConflictBar({ onKeepMine, onTakeTheirs, fromDraft = false }: {
  onKeepMine: () => Promise<void>;
  onTakeTheirs: () => Promise<void>;
  fromDraft?: boolean;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const run = (fn: () => Promise<void>) => async () => {
    setBusy(true);
    try { await fn(); } finally { setBusy(false); }
  };
  return (
    <div className="notes-conflict" role="alert">
      <span>{t(fromDraft ? "notes.draftConflict" : "notes.conflict")}</span>
      {busy && <Spinner size={13} />}
      <button className="chipbtn" disabled={busy} onClick={run(onTakeTheirs)}>{t("notes.loadLatest")}</button>
      <button className="chipbtn" disabled={busy} onClick={run(onKeepMine)}>{t("notes.keepMine")}</button>
    </div>
  );
}
