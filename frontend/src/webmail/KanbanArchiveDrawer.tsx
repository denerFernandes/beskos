import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { backend } from "./backend";
import { Drawer } from "./Drawer";
import { toast } from "./toast";

// Archived tasks of the current board and archived boards, each with a restore action. Restoring a
// task needs an editor role on the board; restoring a board needs a manager (the server decides).
export function KanbanArchiveDrawer({ boardId, canEdit, onRestored, onClose }: {
  boardId: string; canEdit: boolean; onRestored: () => void; onClose: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const cards = useQuery({ queryKey: ["archived-cards", boardId], queryFn: () => backend.archivedCards(boardId), retry: false });
  const boards = useQuery({ queryKey: ["archived-boards"], queryFn: () => backend.archivedBoards(), retry: false });

  const restoreCard = useMutation({
    mutationFn: (id: string) => backend.archiveCard(id, false),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["archived-cards", boardId] }); onRestored(); toast(t("webmail.kanban.cardRestored")); },
    onError: (e) => toast((e as Error).message),
  });
  const restoreBoard = useMutation({
    mutationFn: (id: string) => backend.archiveBoard(id, false),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["archived-boards"] });
      void qc.invalidateQueries({ queryKey: ["boards"] });
      toast(t("webmail.kanban.boardRestored"));
    },
    onError: (e) => toast((e as Error).message),
  });

  return (
    <Drawer title={t("webmail.kanban.archivedTitle")} onClose={onClose}
      footer={<><div className="grow" /><button className="chipbtn" onClick={onClose}>{t("common.close")}</button></>}>
      <h4 className="kb-arch-h">{t("webmail.kanban.archivedCards")}</h4>
      {cards.isLoading ? <div className="loading">…</div>
        : cards.isError ? <p className="err" role="alert">{t("webmail.kanban.archivedLoadFailed")}</p>
        : (cards.data ?? []).length === 0 ? <p className="kb-arch-empty">{t("webmail.kanban.noArchivedCards")}</p>
        : (cards.data ?? []).map((c) => (
          <div className="kb-arch-row" key={c.id}>
            <span className="grow">{c.title}</span>
            {canEdit && <button className="chipbtn" disabled={restoreCard.isPending} onClick={() => restoreCard.mutate(c.id)}>{t("webmail.kanban.restore")}</button>}
          </div>
        ))}
      <h4 className="kb-arch-h">{t("webmail.kanban.archivedBoards")}</h4>
      {boards.isLoading ? <div className="loading">…</div>
        : boards.isError ? <p className="err" role="alert">{t("webmail.kanban.archivedLoadFailed")}</p>
        : (boards.data ?? []).length === 0 ? <p className="kb-arch-empty">{t("webmail.kanban.noArchivedBoards")}</p>
        : (boards.data ?? []).map((b) => (
          <div className="kb-arch-row" key={b.id}>
            <span className="grow">{b.name}</span>
            <button className="chipbtn" disabled={restoreBoard.isPending} onClick={() => restoreBoard.mutate(b.id)}>{t("webmail.kanban.restore")}</button>
          </div>
        ))}
    </Drawer>
  );
}
