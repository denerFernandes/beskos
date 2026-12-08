import { Fragment, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import type { ChatMessage } from "./backend";
import { startsNewDay } from "./chatTime";
import { DaySeparator } from "./DaySeparator";

// Rows of a chat list with a separator at each new day and the "new messages" divider. A row after
// a separator gets no `prev`, so it starts a new author group with its header and time.
export function MessageListItems({ messages, locale, dividerIdx = -1, dividerRef, renderRow }: {
  messages: ChatMessage[]; locale: string; dividerIdx?: number; dividerRef?: Ref<HTMLDivElement>;
  renderRow: (m: ChatMessage, prev: ChatMessage | undefined) => ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <>
      {messages.map((m, i) => {
        const prev = messages[i - 1];
        const newDay = startsNewDay(m.created_at, prev?.created_at);
        const divider = i === dividerIdx;
        return (
          <Fragment key={m.id}>
            {newDay && <DaySeparator iso={m.created_at} locale={locale} />}
            {divider && <div className="chat-unread-divider" ref={dividerRef}><span>{t("chat.newMessages")}</span></div>}
            {renderRow(m, newDay || divider ? undefined : prev)}
          </Fragment>
        );
      })}
    </>
  );
}
