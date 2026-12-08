import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { cardActivityApi, type Column } from "./backend";

// Card history/activity: who created/moved/edited it and when. Read-only, most recent first.
export function TaskActivityLog({ cardId, columns, locale }: { cardId: string; columns: Column[]; locale: string }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["card-activity", cardId], queryFn: () => cardActivityApi.list(cardId), retry: false });
  const items = q.data ?? [];
  if (items.length === 0) return null;
  const colName = (id: string) => columns.find((c) => c.id === id)?.name ?? "";
  const describe = (kind: string, detail: string) => {
    if (kind === "moved") return t("webmail.kanban.actMoved", { column: colName(detail) });
    if (kind === "created") return t("webmail.kanban.actCreated");
    if (kind === "attached") return t("webmail.kanban.actAttached");
    return t("webmail.kanban.actUpdated");
  };
  const when = (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
  return (
    <div className="tk-activity">
      <div className="tk-check-h"><span>{t("webmail.kanban.activity")}</span></div>
      {items.map((a) => (
        <div className="tk-act-item" key={a.id}>
          <span className="tk-act-who">{a.actor_name || "—"}</span> {describe(a.kind, a.detail)}
          <span className="tk-act-when">{when(a.created_at)}</span>
        </div>
      ))}
    </div>
  );
}
