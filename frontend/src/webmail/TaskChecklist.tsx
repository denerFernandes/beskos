import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { checklistApi } from "./backend";
import { toast } from "./toast";
import { IcX } from "../panel/icons";

// Card checklist/subtasks: checkable items with a "2/5" progress bar. Without canEdit (board
// viewer) the list is read-only.
export function TaskChecklist({ cardId, canEdit }: { cardId: string; canEdit: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const q = useQuery({ queryKey: ["checklist", cardId], queryFn: () => checklistApi.list(cardId), retry: false });
  const refresh = () => qc.invalidateQueries({ queryKey: ["checklist", cardId] });
  const add = useMutation({ mutationFn: () => checklistApi.add(cardId, text.trim()), onSuccess: () => { setText(""); refresh(); }, onError: (e) => toast((e as Error).message) });
  const toggle = useMutation({ mutationFn: (i: { id: string; done: boolean }) => checklistApi.toggle(cardId, i.id, i.done), onSuccess: refresh, onError: (e) => toast((e as Error).message) });
  const remove = useMutation({ mutationFn: (id: string) => checklistApi.remove(cardId, id), onSuccess: refresh, onError: (e) => toast((e as Error).message) });
  const items = q.data ?? [];
  const done = items.filter((i) => i.done).length;
  return (
    <div className="tk-check">
      <div className="tk-check-h">
        <span>{t("webmail.kanban.checklist")}</span>
        {items.length > 0 && <span className="tk-check-count">{done}/{items.length}</span>}
      </div>
      {items.length > 0 && (
        <div className="tk-check-bar"><span style={{ width: `${Math.round((done / items.length) * 100)}%` }} /></div>
      )}
      {items.map((i) => (
        <div className={"tk-check-item" + (i.done ? " done" : "")} key={i.id}>
          <label>
            <input type="checkbox" checked={i.done} disabled={!canEdit} onChange={(e) => toggle.mutate({ id: i.id, done: e.target.checked })} />
            <span>{i.text}</span>
          </label>
          {canEdit && <button className="ib" title={t("contacts.remove")} onClick={() => remove.mutate(i.id)}><IcX size={13} /></button>}
        </div>
      ))}
      {q.isError && <p className="err" role="alert">{t("webmail.kanban.checklistLoadFailed")}</p>}
      {canEdit && <div className="tk-check-add">
        <input value={text} placeholder={t("webmail.kanban.checklistAdd")} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && text.trim()) add.mutate(); }} />
        <button className="chipbtn" disabled={!text.trim() || add.isPending} onClick={() => add.mutate()}>{t("webmail.kanban.add")}</button>
      </div>}
    </div>
  );
}
