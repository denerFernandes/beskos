import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";

import { wikiApi } from "./backend";
import { api, hasPerm } from "../api";
import { toast } from "./toast";
import { WikiEditor } from "./WikiEditor";
import { IcPencil } from "../panel/icons";
import { wikiBodyClick } from "./wikiLinks";

// WikiHome (B5): the Wiki app's home screen is an organization "page", editable by whoever
// holds wiki.manage with the same BlockNote editor as the pages. With no content, it shows the default text.

// A page link on the home opens that page in its own space (the link carries only the page id).
export function WikiHome({ onOpenPage }: { onOpenPage: (spaceId: string, pageId: string) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [doc, setDoc] = useState<unknown>([]);

  const home = useQuery({ queryKey: ["wiki-home"], queryFn: () => wikiApi.home(), retry: false });
  const me = useQuery({ queryKey: ["me"], queryFn: api.me, retry: false, staleTime: 60_000 });
  const canEdit = hasPerm(me.data, "wiki.manage"); // PUT /wiki/home requires wiki.manage

  const save = useMutation({
    mutationFn: () => wikiApi.setHome(doc),
    onSuccess: () => { setEditing(false); qc.invalidateQueries({ queryKey: ["wiki-home"] }); toast(t("wiki.saved")); },
    onError: (e) => toast((e as Error).message),
  });

  const openPage = (id: string) => {
    qc.fetchQuery({ queryKey: ["wiki-page", id], queryFn: () => wikiApi.getPage(id), retry: false })
      .then((r) => onOpenPage(r.page.space_id, id))
      .catch((e: Error) => toast(e.message));
  };

  // Loading and failure keep the home shell; the edit tool waits for the content it would replace.
  if (home.isLoading || home.isError) {
    return (
      <article className="wiki-page wiki-home">
        {home.isError
          ? <div className="wiki-empty wiki-load-error">{home.error.message}</div>
          : <div className="wiki-empty wiki-muted">{t("wiki.loading")}</div>}
      </article>
    );
  }
  const h = home.data;

  if (editing) {
    return (
      <article className="wiki-page">
        <header className="wiki-page-head">
          <h1>{t("wiki.homeTitle")}</h1>
          <div className="wiki-page-actions">
            <button className="add" onClick={() => save.mutate()} disabled={save.isPending}>{t("wiki.save")}</button>
            <button className="chipbtn" onClick={() => setEditing(false)}>{t("wiki.cancel")}</button>
          </div>
        </header>
        <WikiEditor value={doc} bodyText={h?.body_text} onChange={setDoc} />
      </article>
    );
  }

  return (
    <article className="wiki-page wiki-home">
      {canEdit && (
        <div className="wiki-home-tools">
          <button className="ib" title={t("wiki.editHome")}
            onClick={() => { setDoc(Array.isArray(h?.body_json) ? h!.body_json : []); setEditing(true); }}>
            <IcPencil size={16} />
          </button>
        </div>
      )}
      {h?.body_html ? (
        <div className="wiki-body" onClick={(e) => wikiBodyClick(e, openPage)} dangerouslySetInnerHTML={{ __html: h.body_html }} />
      ) : (
        <div className="wiki-empty">{t("wiki.selectSpace")}</div>
      )}
    </article>
  );
}
