import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { backend } from "./backend";
import type { OutboxItem } from "./accountApi";
import { Spinner } from "./Spinner";
import { QueryError } from "./QueryError";
import { toast } from "./toast";
import { IcClock, IcPencil, IcTrash, IcX } from "../panel/icons";

// Management of scheduled emails (server-side outbox): lists the sends still pending, which can be
// canceled, and the ones that failed for good, with their reason. Short-window undo-send also
// appears here for a moment — canceling here is equivalent to "undo". The actual send is done by
// the worker; canceling only affects pending ones (409 = too late). A failed send leaves its draft
// in Drafts: onOpenDraft (when given) opens it in the composer; "remove" clears the row.
export function ScheduledModal({ onClose, onOpenDraft }: { onClose: () => void; onOpenDraft?: (emailId: string) => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["outbox"], queryFn: () => backend.outboxList(), refetchInterval: 15000, retry: false });
  const cancel = useMutation({
    mutationFn: (o: OutboxItem) => backend.outboxCancel(o.id),
    onSuccess: (_r, o) => {
      qc.invalidateQueries({ queryKey: ["outbox"] });
      if (o.status === "pending") toast(t("webmail.scheduled.canceled"));
    },
    onError: () => toast(t("webmail.compose.undoTooLate")),
  });
  const items = q.data ?? [];
  const fmt = (iso: string) => new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
  const reason = (o: OutboxItem) => t(`server.${o.fail_reason}`, { defaultValue: t("server.outbox.rejected") });
  return (
    <div className="tk-bg open" onMouseDown={onClose}>
      <div className="tk" onMouseDown={(e) => e.stopPropagation()} style={{ width: 480 }}>
        <header><span><IcClock size={16} /> {t("webmail.scheduled.title")}</span><button className="ib" title={t("common.close")} onClick={onClose}><IcX size={16} /></button></header>
        <div className="body">
          {q.isLoading ? <Spinner />
            : q.isError && !q.data ? <QueryError message={t("webmail.scheduled.loadFailed")} onRetry={() => void q.refetch()} />
            : items.length === 0 ? <div className="empty" style={{ padding: 24 }}>{t("webmail.scheduled.empty")}</div>
            : (
              <div className="sched-list">
                {items.map((o) => (
                  <div key={o.id} className="sched-row">
                    <div className="sched-who">
                      <b>{o.subject || t("webmail.scheduled.noSubject")}</b>
                      <small>{t("webmail.scheduled.to", { rcpts: o.rcpts.join(", ") })}</small>
                      <small className="sched-when"><IcClock size={12} /> {fmt(o.send_at)}</small>
                      {o.status === "failed"
                        ? <small className="sched-fail">{t("webmail.scheduled.failed")}: {reason(o)}</small>
                        : o.attempts > 0 && <small>{t("webmail.scheduled.retrying")}</small>}
                    </div>
                    {o.status === "failed" ? (
                      <>
                        {onOpenDraft && (
                          <button className="chipbtn" onClick={() => { onOpenDraft(o.email_id); onClose(); }}>
                            <IcPencil size={13} /> {t("webmail.scheduled.openDraft")}
                          </button>
                        )}
                        <button className="chipbtn" disabled={cancel.isPending} onClick={() => cancel.mutate(o)}>
                          <IcX size={13} /> {t("webmail.scheduled.dismiss")}
                        </button>
                      </>
                    ) : (
                      <button className="chipbtn danger" disabled={cancel.isPending} onClick={() => cancel.mutate(o)}>
                        <IcTrash size={13} /> {t("webmail.scheduled.cancel")}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
        </div>
      </div>
    </div>
  );
}
