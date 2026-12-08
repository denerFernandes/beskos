import { useTranslation } from "react-i18next";
import type { UploadedBlob } from "../jmap/types";
import type { BigAttachment } from "./useComposeAttachments";
import { IcPaperclip, IcTrash, IcLink } from "../panel/icons";

// Attachment chips of the composer plus the confirmation for files too large to attach. Inline
// images (with a Content-ID) are shown in the body, not here.
export function ComposeAttachments({ atts, bigAtts, pendingBig, uploading, onRemove, onRemoveBig, onConfirmBig, onCancelBig }: {
  atts: UploadedBlob[];
  bigAtts: BigAttachment[];
  pendingBig: File[];
  uploading: number;
  onRemove: (a: UploadedBlob) => void;
  onRemoveBig: (b: BigAttachment) => void;
  onConfirmBig: () => void;
  onCancelBig: () => void;
}) {
  const { t, i18n } = useTranslation();
  const num = (n: number) => new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 0 }).format(n);
  const files = atts.filter((a) => !a.cid);
  return (
    <>
      {(files.length > 0 || bigAtts.length > 0 || uploading > 0) && (
        <div className="cmp-atts">
          {files.map((a) => (
            <span key={a.blobId} className="cmp-att"><IcPaperclip size={13} /> {a.name}
              <small>{num(Math.max(1, Math.round(a.size / 1024)))} KB</small>
              <button title={t("common.removeAttachment")} onClick={() => onRemove(a)}><IcTrash size={12} /></button>
            </span>
          ))}
          {bigAtts.map((b) => (
            <span key={b.fileId} className="cmp-att big" title={t("webmail.compose.bigAttTip")}>
              <IcLink size={13} /> {b.name}
              <small>{num(Math.max(1, Math.round(b.size / (1024 * 1024))))} MB · {t("webmail.compose.bigAttLabel")}</small>
              <button title={t("common.removeAttachment")} onClick={() => onRemoveBig(b)}><IcTrash size={12} /></button>
            </span>
          ))}
          {uploading > 0 && <span className="cmp-att up">{t("webmail.compose.uploading")}…</span>}
        </div>
      )}

      {pendingBig.length > 0 && (
        <div className="bigask">
          <div className="bigask-txt">
            <b>{t("webmail.compose.bigAskTitle", { limit: 10 })}</b>
            <p>{t("webmail.compose.bigAskBody", { limit: 10, names: pendingBig.map((f) => f.name).join(", ") })}</p>
          </div>
          <div className="bigask-actions">
            <button className="chipbtn" onClick={onCancelBig}>{t("webmail.compose.bigAskCancel")}</button>
            <button className="send" onClick={onConfirmBig}>{t("webmail.compose.bigAskConfirm")}</button>
          </div>
        </div>
      )}
    </>
  );
}
