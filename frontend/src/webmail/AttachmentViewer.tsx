import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import type { EmailAttachment } from "../jmap/types";
import type { MailService } from "../jmap/mail";
import { viewerKind } from "./backend";
import { IcDownload, IcPaperclip } from "../panel/icons";
import { ViewerBar } from "./ViewerBar";

// Classifies the attachment by mime-type; falls back to the name's extension when the mime is generic.
function kindOf(type: string, name: string): string | null {
  const t = (type || "").toLowerCase();
  if (t.startsWith("image/")) return "image";
  if (t === "application/pdf") return "pdf";
  if (t.startsWith("video/")) return "video";
  if (t.startsWith("audio/")) return "audio";
  if (t.startsWith("text/")) return "text";
  return viewerKind(name);
}

const MAX_TEXT_CHARS = 2_000_000; // a huge text file would freeze the tab

// Re-wraps the blob behind `url` with a forced MIME type (null = no URL). The declared type of
// an attachment is attacker-controlled; this makes the browser's choice of viewer ours.
function useRetypedUrl(url: string | undefined, type: string | null): string | undefined {
  const [out, setOut] = useState<string>();
  useEffect(() => {
    if (!url || !type) { setOut(undefined); return; }
    let alive = true;
    let made: string | undefined;
    fetch(url).then((r) => r.blob()).then((b) => {
      if (!alive) return;
      made = URL.createObjectURL(new Blob([b], { type }));
      setOut(made);
    }).catch(() => { /* the viewer stays empty; the download button still works */ });
    return () => { alive = false; if (made) URL.revokeObjectURL(made); setOut(undefined); };
  }, [url, type]);
  return out;
}

// Full-screen viewer for an email attachment (image/pdf/video/audio/text). The blob is
// downloaded with authentication (Basic via header) and served as an object URL — <img>/<iframe>/<a>
// don't send the header, so pointing directly at /jmap/download would give a 401.
//
// An attachment is hostile input and a blob: URL shares the app's origin, so nothing is ever
// rendered as an active document: text (including text/html, xml, svg source) is shown as inert
// text in a <pre>; images go through <img>, where SVG cannot run script; the PDF viewer only
// gets a blob whose type we forced to application/pdf.
export function AttachmentViewer({ service, attachment, onClose }: {
  service: MailService; attachment: EmailAttachment; onClose: () => void;
}) {
  const { t } = useTranslation();
  const name = attachment.name || t("webmail.reader.attachment");
  const kind = kindOf(attachment.type, name);

  const blob = useQuery({
    queryKey: ["attblob", attachment.blobId],
    queryFn: () => service.attachmentObjectUrl(attachment.blobId, name, attachment.type),
    retry: false,
    staleTime: Infinity,
    gcTime: 0, // doesn't cache: we revoke the object URL on close
  });
  const url = blob.data;
  const pdfUrl = useRetypedUrl(url, kind === "pdf" ? "application/pdf" : null);
  const text = useQuery({
    queryKey: ["atttext", url],
    queryFn: async () => (await (await fetch(url as string)).text()).slice(0, MAX_TEXT_CHARS),
    enabled: !!url && kind === "text",
    retry: false,
    staleTime: Infinity,
  });

  // Revokes the object URL on unmount (avoids a memory leak).
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  return (
    <div className="viewer-full">
      <ViewerBar title={name} onClose={onClose}>
        {url && <a className="chipbtn" href={url} download={name}><IcDownload size={15} /> {t("files.download")}</a>}
      </ViewerBar>
      <div className="viewer-stage">
        {blob.isLoading && <div className="editor-msg">{t("editor.loading")}</div>}
        {blob.isError && <div className="editor-msg" role="alert">{t("webmail.reader.attachmentFailed")}</div>}
        {url && kind === "image" && <img className="viewer-img" src={url} alt={name} />}
        {pdfUrl && kind === "pdf" && <iframe className="viewer-frame" title={name} src={pdfUrl} />}
        {url && kind === "video" && <video className="viewer-media" src={url} controls autoPlay />}
        {url && kind === "audio" && <div className="viewer-audio"><div className="va-name">{name}</div><audio src={url} controls autoPlay /></div>}
        {kind === "text" && (
          <div className="viewer-text">
            {text.isLoading ? <div className="editor-msg">{t("editor.loading")}</div>
              : text.isError ? <div className="editor-msg" role="alert">{t("webmail.reader.attachmentFailed")}</div>
              : <pre>{text.data}</pre>}
          </div>
        )}
        {url && !kind && (
          <div className="viewer-audio">
            <IcPaperclip size={40} />
            <div className="va-name">{name}</div>
            <a className="chipbtn" href={url} download={name}><IcDownload size={15} /> {t("files.download")}</a>
          </div>
        )}
      </div>
    </div>
  );
}
