import { useState } from "react";
import { useTranslation } from "react-i18next";
import { normalizeLinkUrl } from "./chatUtils";

// Inline "add link" form (label + URL). Only http/https are accepted; a missing scheme becomes https://.
export function AddLinkForm({ onSubmit, onCancel }: { onSubmit: (url: string, title: string) => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [invalid, setInvalid] = useState(false);
  const submit = () => {
    const normalized = normalizeLinkUrl(url);
    if (!normalized) { setInvalid(true); return; }
    onSubmit(normalized, title.trim());
  };
  return (
    <div className="chan-settings" style={{ marginTop: 0, paddingTop: 0, borderTop: 0, marginBottom: 14, alignItems: "stretch" }}>
      <label>{t("chat.panel.linkTitle")}<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("chat.panel.linkTitlePh")} /></label>
      <label>{t("chat.panel.linkUrl")}
        <input autoFocus value={url} aria-invalid={invalid} onChange={(e) => { setUrl(e.target.value); setInvalid(false); }} placeholder="https://" onKeyDown={(e) => { if (e.key === "Enter") submit(); }} />
      </label>
      {invalid && <p className="wh-hint" role="alert">{t("chat.panel.linkInvalid")}</p>}
      <div className="tabpane-actions" style={{ marginBottom: 0 }}>
        <button className="chipbtn" onClick={onCancel}>{t("common.cancel")}</button>
        <button className="chipbtn primary" onClick={submit}>{t("chat.panel.linkAdd")}</button>
      </div>
    </div>
  );
}
