import { useState } from "react";
import { backend, viewerKind, type ChatAttachment } from "./backend";
import { ChatAttachmentViewer } from "./ChatAttachmentViewer";
import { ChatAttachmentPreview, previewKind } from "./ChatAttachmentPreview";
import { IcPaperclip } from "../panel/icons";
import { formatFileSize } from "./chatUtils";

// Attachments of a message: image thumbnails, inline previews (csv/txt/json) and file chips.
export function MessageAttachments({ attachments, locale }: { attachments: ChatAttachment[]; locale: string }) {
  const [viewAtt, setViewAtt] = useState<ChatAttachment | null>(null);
  return (
    <>
      <div className="msg-atts">
        {attachments.map((a) => {
          const kind = viewerKind(a.name);
          const prev = previewKind(a.name);
          return kind === "image" ? (
            <button key={a.file_id} className="att-thumb" onClick={() => setViewAtt(a)}>
              <img src={backend.chatAttachmentUrl(a.file_id, true)} alt={a.name} loading="lazy" />
            </button>
          ) : prev ? (
            // Data at a glance: a CSV becomes a table and a txt/json shows the start, without leaving the conversation.
            <ChatAttachmentPreview key={a.file_id} att={a} kind={prev} onOpen={() => setViewAtt(a)} />
          ) : (
            <button key={a.file_id} className="att-file" onClick={() => (kind ? setViewAtt(a) : window.open(backend.chatAttachmentUrl(a.file_id), "_blank"))}>
              <span className="att-ic"><IcPaperclip size={15} /></span>
              <span className="att-meta"><span className="nm">{a.name}</span><span className="z">{formatFileSize(a.size, locale)}</span></span>
            </button>
          );
        })}
      </div>
      {viewAtt && <ChatAttachmentViewer attachment={viewAtt} onClose={() => setViewAtt(null)} />}
    </>
  );
}
