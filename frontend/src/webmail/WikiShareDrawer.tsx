import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";

import { wikiApi } from "./backend";
import { toast } from "./toast";
import { Drawer } from "./Drawer";
import { WikiGrantsEditor } from "./WikiGrantsEditor";
import { InlineConfirm } from "./InlineConfirm";
import "./wiki.css";

// WikiShareDrawer is the sharing for a WIKI (space) — managers only: grants (person/team/org with a
// view/edit/manage role, via WikiGrantsEditor) + the public read-only link. No native dialogs.

export function WikiShareDrawer({ spaceId, onClose }: { spaceId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  // Turning the link off or replacing it breaks the link already handed out, so both ask first.
  const [confirming, setConfirming] = useState<"disable" | "regenerate" | null>(null);

  const space = useQuery({ queryKey: ["wiki-space", spaceId], queryFn: () => wikiApi.getSpace(spaceId), retry: false });
  const grants = useQuery({ queryKey: ["wiki-grants", spaceId], queryFn: () => wikiApi.listGrants(spaceId), retry: false });
  const refresh = () => qc.invalidateQueries({ queryKey: ["wiki-grants", spaceId] });

  const add = useMutation({
    mutationFn: (v: { subjectType: string; subjectId: string | null; role: string }) =>
      wikiApi.setGrant(spaceId, { subject_type: v.subjectType, subject_id: v.subjectId, role: v.role }),
    onSuccess: () => { refresh(); toast(t("wiki.saved")); },
    onError: (e) => toast((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: (grantId: string) => wikiApi.removeGrant(spaceId, grantId),
    onSuccess: refresh,
    onError: (e) => toast((e as Error).message),
  });
  const setPublic = useMutation({
    mutationFn: (v: { enabled: boolean; regenerate?: boolean }) => wikiApi.setPublic(spaceId, v.enabled, v.regenerate),
    onSuccess: () => { setConfirming(null); qc.invalidateQueries({ queryKey: ["wiki-space", spaceId] }); qc.invalidateQueries({ queryKey: ["wiki-spaces"] }); toast(t("wiki.saved")); },
    onError: (e) => toast((e as Error).message),
  });
  const publicSlug = space.data?.space.public_slug;
  const publicUrl = publicSlug ? `${window.location.origin}/w/${publicSlug}` : "";

  return (
    <Drawer title={t("wiki.share")} onClose={onClose} footer={<><div className="grow" /><button className="chipbtn" onClick={onClose}>{t("wiki.cancel")}</button></>}>
      {space.isError && <div className="wiki-load-error">{space.error.message}</div>}
      <WikiGrantsEditor grants={grants.data ?? []} busy={add.isPending} loadError={grants.error?.message}
        onAdd={(st, sid, role) => add.mutate({ subjectType: st, subjectId: sid, role })}
        onRemove={(id) => remove.mutate(id)} />

      <div className="wiki-public-block">
        <label className="wiki-public-toggle">
          <input type="checkbox" checked={!!publicSlug} onChange={(e) => { if (e.target.checked) setPublic.mutate({ enabled: true }); else setConfirming("disable"); }} disabled={setPublic.isPending || space.isError} />
          <span>{t("wiki.public.enable")}</span>
        </label>
        <p className="wiki-muted">{t("wiki.public.imagesWarn")}</p>
        {publicSlug && (
          <div className="wiki-public-link">
            <input readOnly value={publicUrl} onFocus={(e) => e.currentTarget.select()} />
            <button className="chipbtn" onClick={() => { void navigator.clipboard.writeText(publicUrl); toast(t("wiki.public.copied")); }}>{t("wiki.public.copy")}</button>
            <button className="chipbtn" onClick={() => setConfirming("regenerate")}>{t("wiki.public.regenerate")}</button>
          </div>
        )}
        {confirming === "disable" && (
          <InlineConfirm question={t("wiki.public.disableConfirm")} actionLabel={t("wiki.public.disable")} busy={setPublic.isPending}
            onCancel={() => setConfirming(null)} onConfirm={() => setPublic.mutate({ enabled: false })} />
        )}
        {confirming === "regenerate" && (
          <InlineConfirm question={t("wiki.public.regenerateConfirm")} actionLabel={t("wiki.public.regenerate")} busy={setPublic.isPending}
            onCancel={() => setConfirming(null)} onConfirm={() => setPublic.mutate({ enabled: true, regenerate: true })} />
        )}
      </div>
    </Drawer>
  );
}
