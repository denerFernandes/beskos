import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";
import { backend } from "./backend";
import { toast } from "./toast";
import { isDedicatedWindow, closeSelfWindow } from "./nativeWindow";
import { keepExtension } from "./filesFormat";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare global { interface Window { DocsAPI?: any } }

// Loads the Document Server's api.js once (caches the Promise per URL).
const loaded = new Map<string, Promise<void>>();
function loadScript(src: string): Promise<void> {
  if (!loaded.has(src)) {
    loaded.set(src, new Promise((resolve, reject) => {
      const el = document.createElement("script");
      el.src = src; el.async = true;
      el.onload = () => resolve();
      el.onerror = () => reject(new Error("editor_script_failed"));
      document.body.appendChild(el);
    }));
  }
  return loaded.get(src)!;
}

// Office editor (OnlyOffice Document Server) in full screen, with NO bar of ours on top: close
// and rename live in the editor's own header, which already carries the Beskos brand. Both only
// exist because we register the events here — it's `onRequestClose` that makes the X appear, and
// `onRequestRename` that makes the title editable (see api.js: canRequestClose/canRename derive
// from the events).
export function EditorView() {
  const { t, i18n } = useTranslation();
  const nav = useNavigate();
  const { id } = useParams<{ id: string }>();
  const mount = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const editor = useRef<any>(null);
  const qc = useQueryClient();
  // The Document Server script failed to load: the session exists but no editor can be drawn.
  const [scriptFailed, setScriptFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Current file name, so a rename from the editor header keeps the extension.
  const nameRef = useRef("");
  const leave = () => { if (isDedicatedWindow()) closeSelfWindow(); else nav("/mail/files"); };

  const themeNow = () => {
    const attr = document.documentElement.getAttribute("data-theme");
    if (attr) return attr;
    return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  };
  const session = useQuery({
    queryKey: ["edit-session", id],
    queryFn: () => backend.editSession(id!, i18n.language || "pt-BR", themeNow()),
    retry: false,
    enabled: !!id,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (!session.data || !mount.current) return;
    let cancelled = false;
    nameRef.current = session.data.name;
    setScriptFailed(false);
    loadScript(session.data.apiJs).then(() => {
      if (cancelled || !mount.current) return;
      if (!window.DocsAPI) { setScriptFailed(true); return; }
      editor.current = new window.DocsAPI.DocEditor(mount.current.id, {
        ...session.data!.config,
        events: {
          // Header X: a dedicated window closes itself; in a normal tab, it goes back to Drive.
          onRequestClose: leave,
          // Header title becomes editable; the new name arrives in `data`.
          onRequestRename: (e: { data?: string }) => {
            const name = keepExtension(nameRef.current, String(e?.data ?? ""));
            if (!name) return;
            backend.renameFile(id!, name)
              .then(() => {
                nameRef.current = name;
                qc.invalidateQueries({ queryKey: ["files"] });
                qc.invalidateQueries({ queryKey: ["docs-recent"] });
                toast(t("files.renamed"));
              })
              .catch((err) => toast((err as Error).message));
          },
        },
      });
    }).catch(() => {
      // A failed script load is cached; drop it so "try again" fetches it anew.
      loaded.delete(session.data!.apiJs);
      if (!cancelled) setScriptFailed(true);
    });
    return () => {
      cancelled = true;
      try { editor.current?.destroyEditor?.(); } catch { /* noop */ }
      editor.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.data, attempt]);

  return (
    <div className="editor-full">
      <div className="editor-stage">
        {session.isLoading && (
          <div className="editor-msg"><div><h1>{t("editor.title")}</h1><p>{t("editor.loading")}</p></div></div>
        )}
        {(session.isError || scriptFailed) && (
          <div className="editor-msg" role="alert">
            <div>
              <h1>{t("editor.title")}</h1>
              <p>{session.isError ? (session.error as Error).message : t("editor.scriptFailed")}</p>
              <button className="chipbtn" onClick={() => { if (scriptFailed) setAttempt((n) => n + 1); else void session.refetch(); }}>{t("common.retry")}</button>
              {" "}
              <button className="chipbtn" onClick={leave}>{t("common.back")}</button>
            </div>
          </div>
        )}
        <div id="oo-editor" ref={mount} className="editor-frame" />
      </div>
    </div>
  );
}
