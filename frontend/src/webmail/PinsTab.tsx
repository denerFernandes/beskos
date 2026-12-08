import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { backend } from "./backend";
import { toast } from "./toast";
import { QueryError } from "./QueryError";
import { InlineConfirm } from "./InlineConfirm";

// Pins: the channel's pinned messages. The websocket "pins" event is not forwarded to this tab, so it
// also polls: a pin made by someone else shows up within PINS_POLL_MS.
const PINS_POLL_MS = 20000;

export function PinsTab({ channelId, onJump }: { channelId: string; onJump?: (msgId: string) => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pinsQ = useQuery({ queryKey: ["chat-pins", channelId], queryFn: () => backend.chatPins(channelId), retry: false, refetchInterval: PINS_POLL_MS });
  const unpin = async (id: string) => {
    setBusy(true);
    try {
      await backend.chatPin(id, false);
      setConfirmId(null);
      await qc.invalidateQueries({ queryKey: ["chat-pins", channelId] });
    } catch { toast(t("chat.row.pinFailed")); }
    finally { setBusy(false); }
  };
  const pins = pinsQ.data?.pins ?? [];
  if (pinsQ.isError) return <QueryError message={t("chat.panel.pinsLoadError")} onRetry={() => void pinsQ.refetch()} />;
  if (pinsQ.isLoading) return <div className="loading">…</div>;
  return (
    <div>
      {pins.length === 0 ? <div className="ann-empty">{t("chat.noPins")}</div> : (
        <div className="chan-list">
          {pins.map((p) => (
            <div key={p.id} className="chan-listitem">
              <button className="cl-jump" onClick={() => onJump?.(p.id)} title={t("chat.jumpToMessage")}>
                <div className="cl-body">{p.body}</div>
                <div className="cl-meta">{p.author} · {new Date(p.created_at).toLocaleDateString(i18n.language, { day: "2-digit", month: "short" })}</div>
              </button>
              {confirmId === p.id
                ? <InlineConfirm question={t("chat.panel.unpinConfirm")} actionLabel={t("chat.unpin")} busy={busy} onConfirm={() => void unpin(p.id)} onCancel={() => setConfirmId(null)} />
                : <button className="chipbtn" onClick={() => setConfirmId(p.id)}>{t("chat.unpin")}</button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
