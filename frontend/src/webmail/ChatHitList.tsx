import { useTranslation } from "react-i18next";
import { shortTime } from "./util";
import { Spinner } from "./Spinner";
import { snippet } from "./chatSearch";

export interface ChatHit { id: string; channel_id: string; channel_name: string; channel_kind: string; author: string; body: string; created_at: string; channel_archived?: boolean }

// A list of message hits in the chat rail (search results, saved messages). Loading, failure and
// "nothing found" are three different states: a failed request never reads as an empty result.
// With a `term`, each hit shows the text around the match with the match highlighted.
export function ChatHitList({ title, hits, pending, failed, emptyText, errorText, locale, term = "", onRetry, onPick }: {
  title?: string; hits: ChatHit[]; pending: boolean; failed: boolean; emptyText: string; errorText: string; locale: string;
  term?: string; onRetry: () => void; onPick: (h: ChatHit) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="chat-results">
      {title && <div className="chat-section">{title}</div>}
      {pending ? <div className="loading"><Spinner /></div>
        : failed ? (
          <div className="chat-list-error" role="alert">
            <span>{errorText}</span>
            <button className="chipbtn" onClick={onRetry}>{t("common.retry")}</button>
          </div>
        )
        : hits.length === 0 ? <div className="chat-empty">{emptyText}</div>
        : hits.map((h) => {
          const s = snippet(h.body, term);
          return (
            <button key={h.id} className={"sr" + (h.channel_archived ? " archived" : "")} onClick={() => onPick(h)}>
              <div className="sr-h">
                <span className="sr-ch">{h.channel_kind === "dm" ? "@" : "#"}{h.channel_name}</span>
                {h.channel_archived && <span className="sr-arch">{t("chat.search.archived")}</span>}
                <span className="tm">{shortTime(h.created_at, locale)}</span>
              </div>
              <div className="sr-b"><b>{h.author}:</b> {s.before}{s.match && <mark>{s.match}</mark>}{s.after}</div>
            </button>
          );
        })}
    </div>
  );
}
