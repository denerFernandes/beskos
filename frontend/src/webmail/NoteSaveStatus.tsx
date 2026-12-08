import { useTranslation } from "react-i18next";

import { Spinner } from "./Spinner";
import type { SaveStatus } from "./useNoteAutosave";
import "./notes.css";

// Save state of a note being edited: a spinner while a save is pending or running, and a lasting
// "not saved" mark with a retry after a failure.
export function NoteSaveStatus({ status, onRetry }: { status: SaveStatus; onRetry: () => void }) {
  const { t } = useTranslation();
  if (status === "pending" || status === "saving") return <Spinner size={13} />;
  if (status !== "unsaved") return null;
  return (
    <span className="notes-unsaved">
      {t("notes.unsaved")}
      <button className="chipbtn" onClick={onRetry}>{t("notes.retrySave")}</button>
    </span>
  );
}
