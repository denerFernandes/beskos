import { useTranslation } from "react-i18next";

// Error state of a failed query: never rendered like an empty list. Shows the reason and a retry button.
export function QueryError({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="chan-arch-confirm" role="alert">
      <span>{message}</span>
      <button className="chipbtn" onClick={onRetry}>{t("chat.panel.retry")}</button>
    </div>
  );
}
