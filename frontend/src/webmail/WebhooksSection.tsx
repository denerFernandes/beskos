import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { backend, ApiError } from "./backend";
import { toast } from "./toast";
import { publicUrl } from "../apiBase";
import { InlineConfirm } from "./InlineConfirm";
import { QueryError } from "./QueryError";

// Integrations (incoming webhooks): each one is a public URL token that turns into a bot message in
// the channel. Useful for CI/alerts/external services to post without login. Managers only (the backend
// answers 403 to everyone else).
export function WebhooksSection({ channelId }: { channelId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const hooksQ = useQuery({ queryKey: ["chat-webhooks", channelId], queryFn: () => backend.chatWebhooks(channelId), retry: false });
  const hooks = hooksQ.data ?? [];
  const refresh = () => qc.invalidateQueries({ queryKey: ["chat-webhooks", channelId] });
  const hookUrl = (token: string) => publicUrl(`/api/public/chat/hook/${token}`);
  const create = async () => {
    try { await backend.chatCreateWebhook(channelId, name.trim() || t("chat.webhookDefault")); setName(""); refresh(); }
    catch (e) { toast((e as Error).message); }
  };
  const del = async (id: string) => {
    try { await backend.chatDeleteWebhook(id); setDeleting(null); refresh(); } catch (e) { toast((e as Error).message); }
  };
  const copy = (token: string) => { void navigator.clipboard?.writeText(hookUrl(token)); toast(t("chat.webhookCopied")); };
  const forbidden = hooksQ.error instanceof ApiError && hooksQ.error.status === 403;
  return (
    <div className="chan-webhooks">
      <h4>{t("chat.webhooks")}</h4>
      <p className="wh-hint">{t("chat.webhooksHint")}</p>
      {forbidden ? <p className="wh-hint" role="alert">{t("chat.panel.webhooksForbidden")}</p>
        : hooksQ.isError ? <QueryError message={t("chat.panel.webhooksLoadError")} onRetry={() => void hooksQ.refetch()} />
        : (
          <>
            <div className="wh-add">
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("chat.webhookNamePh")} onKeyDown={(e) => { if (e.key === "Enter") void create(); }} />
              <button className="chipbtn" onClick={() => void create()}>{t("chat.webhookCreate")}</button>
            </div>
            {hooksQ.isLoading && <p className="wh-hint">…</p>}
            {hooks.map((h) => (
              <div key={h.id} className="wh-row">
                <div className="wh-who"><b>{h.name}</b><code className="wh-url">{hookUrl(h.token)}</code></div>
                {deleting === h.id ? (
                  <InlineConfirm question={t("chat.webhookDeleteConfirm")} actionLabel={t("chat.panel.webhookDeleteDo")} onConfirm={() => void del(h.id)} onCancel={() => setDeleting(null)} />
                ) : (
                  <>
                    <button className="chipbtn" onClick={() => copy(h.token)}>{t("chat.webhookCopy")}</button>
                    <button className="chipbtn danger" onClick={() => setDeleting(h.id)}>{t("chat.panel.webhookDelete")}</button>
                  </>
                )}
              </div>
            ))}
          </>
        )}
    </div>
  );
}
