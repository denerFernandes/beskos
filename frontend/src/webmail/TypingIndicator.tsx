import { useTranslation } from "react-i18next";
import { typingLabel } from "./chatTyping";

// "A is typing", "A and B are typing", or "Several people are typing".
export function TypingIndicator({ names }: { names: string[] }) {
  const { t } = useTranslation();
  const label = typingLabel(names);
  if (!label) return null;
  return <div className="typing" aria-live="polite">{t(label.key, label.values)}</div>;
}
