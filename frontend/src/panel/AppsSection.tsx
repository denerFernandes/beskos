import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { toast } from "../webmail/toast";
import { IcColumns } from "./icons";

// Some app ids don't match the rail's i18n key (kanban→board, cal→calendar).
const APP_I18N: Record<string, string> = { kanban: "board", cal: "calendar" };

// AppsSection: the admin turns organization apps on/off. Turning one off makes the app disappear
// from the menu for everyone, cuts the integration between apps, and the assistant loses its tools
// and its agent for that app.
export function AppsSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-apps"], queryFn: () => api.appsGet(), retry: false });
  const set = useMutation({
    mutationFn: (disabled: string[]) => api.appsSet(disabled),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-apps"] });
      qc.invalidateQueries({ queryKey: ["me"] }); // the rail re-reads disabled_apps from here
      toast(t("panel.appsSaved"));
    },
    onError: (e) => toast((e as Error).message),
  });

  const d = q.data;
  const disabled = new Set(d?.disabled ?? []);
  const toggle = (id: string) => {
    const next = new Set(disabled);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    set.mutate([...next]);
  };

  return (
    <>
    <div className="pnl-top"><div><h1>{t("panel.apps")}</h1><div className="desc">{t("panel.appsHint")}</div></div></div>
    <div className="pnl-content">
    <div className="pnl-card">
      <div className="pnl-card-h"><IcColumns size={16} /><h3>{t("panel.apps")}</h3></div>
      <div className="pnl-card-b">
        {q.isPending && <div className="pnl-empty">…</div>}
        {q.isError && <div className="pnl-empty pnl-err">{t("panel.appsLoadFailed")}</div>}
        {(d?.apps ?? []).map((id) => (
          <label key={id} className="apps-row">
            <span>{t(`webmail.apps.${APP_I18N[id] ?? id}`)}</span>
            <span className="switch">
              <input type="checkbox" checked={!disabled.has(id)} disabled={set.isPending} onChange={() => toggle(id)} />
              <span className="track" />
            </span>
          </label>
        ))}
      </div>
    </div>
    </div>
    </>
  );
}
