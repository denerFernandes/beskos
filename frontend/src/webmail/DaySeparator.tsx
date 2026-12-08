import { useTranslation } from "react-i18next";
import { chatDayLabel } from "./chatTime";

// Separator between messages of different days in a chat list.
export function DaySeparator({ iso, locale }: { iso: string; locale: string }) {
  const { t } = useTranslation();
  const label = chatDayLabel(iso, locale, { today: t("chat.feed.today"), yesterday: t("chat.feed.yesterday") });
  return <div className="chat-day-sep" role="separator"><span>{label}</span></div>;
}
