import { useTranslation } from "react-i18next";

// Delivery state under an optimistic row: a quiet "sending" hint, or the failure with retry/discard.
export function MessageSendState({ failed, onRetry, onDiscard }: { failed: boolean; onRetry?: () => void; onDiscard?: () => void }) {
  const { t } = useTranslation();
  if (!failed) return <div className="msg-sending" role="status">{t("chat.row.sending")}</div>;
  return (
    <div className="msg-failed" role="alert">
      <span>{t("chat.row.sendFailed")}</span>
      <button className="chipbtn" onClick={onRetry}>{t("chat.row.retry")}</button>
      <button className="chipbtn danger" onClick={onDiscard}>{t("chat.row.discard")}</button>
    </div>
  );
}
