import { useTranslation } from "react-i18next";
import { formatBytes, isUnlimitedQuota } from "./filesFormat";

// Storage quota indicator for the Drive top bar. A plan without a cap shows the usage and the word
// "unlimited", with no bar to fill.
export function StorageBar({ used, max }: { used: number; max: number }) {
  const { t, i18n } = useTranslation();
  const unlimited = isUnlimitedQuota(max);
  const usedTxt = formatBytes(used, i18n.language);
  const label = unlimited
    ? t("drive.storageUsedUnlimited", { used: usedTxt })
    : t("files.storageUsed", { used: usedTxt, max: formatBytes(max, i18n.language) });
  const pct = unlimited ? 0 : Math.min(100, Math.round((used / max) * 100));
  return (
    <div className="storage-bar" title={label}>
      {!unlimited && <div className="sb-track"><div className="sb-fill" style={{ width: `${pct}%` }} /></div>}
      <span className="sb-label">{label}</span>
    </div>
  );
}
