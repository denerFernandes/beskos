import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { ApiError, backend, viewerKind, type ChannelAttachment } from "./backend";
import { ChatAttachmentViewer } from "./ChatAttachmentViewer";
import { QueryError } from "./QueryError";
import { formatFileSize } from "./chatUtils";
import { IcPaperclip } from "../panel/icons";

// Files sent in the channel's messages. Hidden silently while the endpoint does not exist (404).
export function SharedAttachments({ channelId, onJump }: { channelId: string; onJump?: (messageId: string) => void }) {
  const { t, i18n } = useTranslation();
  const [viewing, setViewing] = useState<ChannelAttachment | null>(null);
  const q = useQuery({ queryKey: ["chat-attachments", channelId], queryFn: () => backend.chatChannelAttachments(channelId), retry: false });
  if (q.error instanceof ApiError && q.error.status === 404) return null;
  const items = q.data?.attachments ?? [];
  const date = (iso: string) => new Date(iso).toLocaleDateString(i18n.language, { day: "2-digit", month: "short", year: "numeric" });
  const open = (a: ChannelAttachment) => (viewerKind(a.name) ? setViewing(a) : window.open(backend.chatAttachmentUrl(a.file_id), "_blank"));
  return (
    <section style={{ marginTop: 16 }}>
      <h4 style={{ margin: "0 0 8px" }}>{t("chat.panel.sharedInMessages")} <span className="n">{items.length}</span></h4>
      {q.isError && <QueryError message={t("chat.panel.sharedLoadError")} onRetry={() => void q.refetch()} />}
      {q.isLoading && <div className="loading">…</div>}
      {q.isSuccess && (items.length === 0 ? <div className="ann-empty">{t("chat.panel.noSharedFiles")}</div> : (
        <div className="chan-list">
          {items.map((a) => (
            <div key={a.file_id + a.message_id} className="chan-listitem">
              <IcPaperclip size={15} />
              <button className="cl-jump" title={t("chat.panel.openAttachment")} onClick={() => open(a)}>
                <div className="cl-body">{a.name}</div>
                <div className="cl-meta">{formatFileSize(a.size, i18n.language)} · {a.author_name} · {date(a.created_at)}</div>
              </button>
              {onJump && <button className="chipbtn" onClick={() => onJump(a.message_id)}>{t("chat.jumpToMessage")}</button>}
            </div>
          ))}
        </div>
      ))}
      {viewing && <ChatAttachmentViewer attachment={{ file_id: viewing.file_id, name: viewing.name, size: viewing.size }} onClose={() => setViewing(null)} />}
    </section>
  );
}
