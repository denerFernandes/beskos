import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { backend } from "./backend";
import { toast } from "./toast";
import { formatFileSize } from "./chatUtils";
import { AddLinkForm } from "./AddLinkForm";
import { QueryError } from "./QueryError";
import { SharedAttachments } from "./SharedAttachments";
import { IcTrash, IcPaperclip, IcLink } from "../panel/icons";

// Channel files & links: a curated collection (items added to the channel). Any member adds and removes.
// Files sent in messages are listed below it (SharedAttachments).
export function FilesLinksTab({ channelId, onJump }: { channelId: string; onJump?: (messageId: string) => void }) {
  const { t, i18n } = useTranslation();
  const [uploading, setUploading] = useState(false);
  const [addingLink, setAddingLink] = useState(false);
  const fileIn = useRef<HTMLInputElement>(null);
  const bmQ = useQuery({ queryKey: ["chat-bookmarks", channelId], queryFn: () => backend.chatBookmarks(channelId), retry: false });
  const items = bmQ.data?.bookmarks ?? [];
  const files = items.filter((b) => b.kind === "file");
  const links = items.filter((b) => b.kind === "link");

  const addLink = async (url: string, title: string) => {
    try { await backend.chatAddBookmark(channelId, { kind: "link", url, title }); setAddingLink(false); void bmQ.refetch(); } catch (e) { toast((e as Error).message); }
  };
  const onFile = async (f?: File) => {
    if (!f) return;
    setUploading(true);
    try {
      const rec = await backend.uploadFile(f);
      await backend.chatAddBookmark(channelId, { kind: "file", file_id: rec.id, file_name: f.name, file_size: f.size });
      void bmQ.refetch();
    } catch (e) { toast((e as Error).message); }
    finally { setUploading(false); }
  };
  const remove = async (bid: string) => { try { await backend.chatDeleteBookmark(channelId, bid); void bmQ.refetch(); } catch (e) { toast((e as Error).message); } };

  return (
    <div>
      <div className="tabpane-actions">
        <button className="chipbtn" onClick={() => setAddingLink(true)}><IcLink size={14} /> {t("chat.addLink")}</button>
        <button className="chipbtn" disabled={uploading} onClick={() => fileIn.current?.click()}><IcPaperclip size={14} /> {uploading ? "…" : t("chat.addFile")}</button>
        <input ref={fileIn} type="file" hidden onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ""; }} />
      </div>
      {addingLink && <AddLinkForm onSubmit={(u, ti) => void addLink(u, ti)} onCancel={() => setAddingLink(false)} />}
      {bmQ.isError && <QueryError message={t("chat.panel.filesLoadError")} onRetry={() => void bmQ.refetch()} />}
      {bmQ.isLoading && <div className="loading">…</div>}
      {bmQ.isSuccess && (
        <>
          <p className="wh-hint">{t("chat.panel.addedHint")}</p>
          <h4 style={{ margin: "4px 0 8px" }}>{t("chat.files")} <span className="n">{files.length}</span></h4>
          {files.length === 0 ? <div className="ann-empty" style={{ marginBottom: 14 }}>{t("chat.panel.noFilesAdded")}</div> : (
            <div className="chan-list" style={{ marginBottom: 16 }}>
              {files.map((f) => (
                <div key={f.id} className="chan-listitem">
                  <IcPaperclip size={15} />
                  <a href={backend.bookmarkDownloadUrl(channelId, f.id)} style={{ flex: 1, minWidth: 0, color: "inherit", textDecoration: "none" }}>
                    <div className="cl-body">{f.file_name}</div><div className="cl-meta">{formatFileSize(f.file_size, i18n.language)}</div>
                  </a>
                  <button className="ib" title={t("chat.removeBookmark")} aria-label={t("chat.removeBookmark")} onClick={() => void remove(f.id)}><IcTrash size={14} /></button>
                </div>
              ))}
            </div>
          )}
          <h4 style={{ margin: "0 0 8px" }}>{t("chat.links")} <span className="n">{links.length}</span></h4>
          {links.length === 0 ? <div className="ann-empty">{t("chat.panel.noLinksAdded")}</div> : (
            <div className="chan-list">
              {links.map((l) => (
                <div key={l.id} className="chan-listitem">
                  <IcLink size={15} />
                  <a href={l.url} target="_blank" rel="noopener noreferrer nofollow" style={{ flex: 1, minWidth: 0, color: "inherit", textDecoration: "none" }}>
                    <div className="cl-body">{l.title || l.url}</div>{l.title && <div className="cl-meta">{l.url}</div>}
                  </a>
                  <button className="ib" title={t("chat.removeBookmark")} aria-label={t("chat.removeBookmark")} onClick={() => void remove(l.id)}><IcTrash size={14} /></button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
      <SharedAttachments channelId={channelId} onJump={onJump} />
    </div>
  );
}
