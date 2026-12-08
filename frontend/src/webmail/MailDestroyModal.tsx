import { IcX } from "../panel/icons";

// Confirmation before deleting messages permanently (Trash/Spam), from the reader, the batch bar
// or the keyboard. Same dialog shell as MailEmptyFolderModal.
interface MailDestroyModalProps {
  count: number;
  onCancel: () => void;
  onConfirm: () => void;
  t: (key: string, opts?: Record<string, unknown>) => string;
}

export function MailDestroyModal({ count, onCancel, onConfirm, t }: MailDestroyModalProps) {
  return (
    <div className="tk-bg open" onMouseDown={onCancel}>
      <div className="tk" onMouseDown={(e) => e.stopPropagation()} style={{ width: 380 }}>
        <header><span>{t("webmail.deleteForever")}</span><button className="ib" title={t("common.close")} onClick={onCancel}><IcX size={15} /></button></header>
        <div className="body"><p className="desc">{t("webmail.deleteForeverConfirm", { n: count })}</p>
          <div className="drawer-actions">
            <button className="chipbtn" onClick={onCancel}>{t("common.cancel")}</button>
            <button className="add danger" onClick={onConfirm}>{t("webmail.deleteForever")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
