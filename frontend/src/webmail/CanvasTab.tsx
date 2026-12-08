import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { backend } from "./backend";
import { sanitizeRich } from "./mailHtml";
import { toast } from "./toast";
import { InlineConfirm } from "./InlineConfirm";
import { QueryError } from "./QueryError";

// Canvas: the channel's shared rich document. Any member edits and saves it.
export function CanvasTab({ channelId }: { channelId: string }) {
  const { t } = useTranslation();
  const ed = useRef<HTMLDivElement>(null);
  const [saving, setSaving] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const canvasQ = useQuery({ queryKey: ["chat-canvas", channelId], queryFn: () => backend.chatCanvas(channelId), retry: false });
  // Canvas is HTML saved by any channel member. ALWAYS sanitize before injecting via
  // innerHTML (on read) and before persisting (defense in depth) — otherwise it is stored XSS.
  useEffect(() => { if (ed.current && canvasQ.data) ed.current.innerHTML = sanitizeRich(canvasQ.data.canvas); }, [canvasQ.data]);
  const exec = (e: React.MouseEvent, cmd: string, arg?: string) => { e.preventDefault(); document.execCommand(cmd, false, arg); ed.current?.focus(); };
  const save = async () => { setSaving(true); try { await backend.chatSaveCanvas(channelId, sanitizeRich(ed.current?.innerHTML ?? "")); toast(t("chat.canvasSaved")); } catch (e) { toast((e as Error).message); } finally { setSaving(false); } };
  const clear = async () => {
    setConfirmClear(false);
    try { await backend.chatSaveCanvas(channelId, ""); if (ed.current) ed.current.innerHTML = ""; toast(t("chat.canvasCleared")); } catch (e) { toast((e as Error).message); }
  };
  if (canvasQ.isError) return <QueryError message={t("chat.panel.canvasLoadError")} onRetry={() => void canvasQ.refetch()} />;
  const fmt = (label: string, cmd: string, face: React.ReactNode, arg?: string) => (
    <button title={label} aria-label={label} onMouseDown={(e) => exec(e, cmd, arg)}>{face}</button>
  );
  return (
    <div>
      <div className="tools sig-tools">
        {fmt(t("chat.panel.fmtBold"), "bold", <b>B</b>)}
        {fmt(t("chat.panel.fmtItalic"), "italic", <i>I</i>)}
        {fmt(t("chat.panel.fmtList"), "insertUnorderedList", "☰")}
        {fmt(t("chat.panel.fmtHeading"), "formatBlock", "H", "h3")}
        <span className="grow" />
        <button className="chipbtn" disabled={canvasQ.isLoading} onClick={() => setConfirmClear(true)}>{t("chat.canvasClear")}</button>
        <button className="chipbtn primary" disabled={saving || canvasQ.isLoading} onClick={() => void save()} style={{ marginInlineStart: 6 }}>{saving ? "…" : t("chat.saveCanvas")}</button>
      </div>
      {confirmClear && <InlineConfirm question={t("chat.canvasClearConfirm")} actionLabel={t("chat.panel.canvasClearDo")} onConfirm={() => void clear()} onCancel={() => setConfirmClear(false)} />}
      {canvasQ.isLoading && <div className="loading">…</div>}
      <div className="sig-surface" style={{ minHeight: 300 }} ref={ed} contentEditable={!canvasQ.isLoading} suppressContentEditableWarning data-ph={t("chat.canvasPh")} />
    </div>
  );
}
