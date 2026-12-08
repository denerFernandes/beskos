import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { backend, cardAttachmentsApi } from "./backend";
import { triggerDownload } from "../apiBase";
import { toast } from "./toast";
import { formatBytes } from "./filesFormat";
import { IcX, IcPaperclip, IcDownload } from "../panel/icons";

// Card attachments: links files from Files (search by name) and downloads/removes. Download is
// tenant-scoped. Without canEdit (board viewer) attachments can only be downloaded.
export function TaskAttachments({ cardId, canEdit }: { cardId: string; canEdit: boolean }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const list = useQuery({ queryKey: ["card-attachments", cardId], queryFn: () => cardAttachmentsApi.list(cardId), retry: false });
  const search = useQuery({ queryKey: ["files-search", q], queryFn: () => backend.searchFiles(q), enabled: q.trim().length > 0, retry: false });
  const refresh = () => qc.invalidateQueries({ queryKey: ["card-attachments", cardId] });
  const attach = useMutation({ mutationFn: (fileId: string) => cardAttachmentsApi.attach(cardId, fileId), onSuccess: () => { setQ(""); refresh(); }, onError: (e) => toast((e as Error).message) });
  const detach = useMutation({ mutationFn: (attId: string) => cardAttachmentsApi.detach(cardId, attId), onSuccess: refresh, onError: (e) => toast((e as Error).message) });
  const fmtSize = (n: number) => formatBytes(n, i18n.language);
  const attached = new Set((list.data ?? []).map((a) => a.file_id));
  const hits = (search.data?.files ?? []).filter((f) => !attached.has(f.id)).slice(0, 5);
  return (
    <div className="tk-att">
      <div className="tk-check-h"><span>{t("webmail.kanban.attachments")}</span></div>
      {(list.data ?? []).map((a) => (
        <div className="tk-att-item" key={a.id}>
          <span className="ic"><IcPaperclip size={14} /></span>
          <span className="grow nm">{a.name}</span>
          <span className="sz">{fmtSize(a.size)}</span>
          <button className="ib" title={t("files.download")} onClick={() => triggerDownload(cardAttachmentsApi.downloadUrl(cardId, a.id), a.name)}><IcDownload size={14} /></button>
          {canEdit && <button className="ib" title={t("contacts.remove")} onClick={() => detach.mutate(a.id)}><IcX size={13} /></button>}
        </div>
      ))}
      {list.isError && <p className="err" role="alert">{t("webmail.kanban.attachmentsLoadFailed")}</p>}
      {canEdit && <div className="tk-att-add">
        <input value={q} placeholder={t("webmail.kanban.attachSearch")} onChange={(e) => setQ(e.target.value)} />
        {hits.length > 0 && (
          <div className="tk-att-sugg">
            {hits.map((f) => (
              <button key={f.id} type="button" onMouseDown={(e) => { e.preventDefault(); attach.mutate(f.id); }}>
                <IcPaperclip size={13} /> {f.name}
              </button>
            ))}
          </div>
        )}
      </div>}
    </div>
  );
}
