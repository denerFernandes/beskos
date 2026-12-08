import { useTranslation } from "react-i18next";

// Inline confirmation (the project uses no native dialogs): question, cancel and the destructive action
// side by side, in place of the control that triggered it.
export function InlineConfirm({ question, actionLabel, busy, onConfirm, onCancel }: {
  question: string; actionLabel: string; busy?: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="chan-arch-confirm" role="alertdialog" aria-label={question}>
      <span>{question}</span>
      <button className="chipbtn" onClick={onCancel}>{t("common.cancel")}</button>
      <button className="chipbtn danger" disabled={busy} onClick={onConfirm}>{actionLabel}</button>
    </div>
  );
}
