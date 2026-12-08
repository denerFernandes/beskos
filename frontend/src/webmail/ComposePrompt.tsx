import { useState } from "react";
import { useTranslation } from "react-i18next";

// Inline one-field prompt inside the composer (template name, link address). Replaces the browser's
// native prompt dialog.
export function ComposePrompt({ label, initial = "", confirmLabel, onConfirm, onCancel }: {
  label: string;
  initial?: string;
  confirmLabel: string;
  onConfirm: (value: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initial);
  const submit = () => { const v = value.trim(); if (v) onConfirm(v); };
  return (
    <div className="cmp-prompt">
      <input autoFocus value={value} placeholder={label} aria-label={label}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } else if (e.key === "Escape") { e.stopPropagation(); onCancel(); } }} />
      <button type="button" className="chipbtn" onClick={onCancel}>{t("common.cancel")}</button>
      <button type="button" className="send" disabled={!value.trim()} onClick={submit}>{confirmLabel}</button>
    </div>
  );
}
