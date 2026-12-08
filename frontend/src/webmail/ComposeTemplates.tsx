import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { backend } from "./backend";
import { toast } from "./toast";
import { composeErrorText } from "./composeErrors";
import { ComposePrompt } from "./ComposePrompt";
import type { MailTemplate } from "./accountApi";
import { IcSparkle, IcTrash } from "../panel/icons";

// Template menu of the composer: insert a saved template, save the current message as one, or
// delete one. current() returns the subject and HTML body to save.
export function ComposeTemplates({ onInsert, current }: {
  onInsert: (tpl: MailTemplate) => void;
  current: () => { subject: string; body_html: string };
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  const templatesQ = useQuery({ queryKey: ["mail-templates"], queryFn: () => backend.templatesList(), retry: false, enabled: open });
  const refresh = () => qc.invalidateQueries({ queryKey: ["mail-templates"] });

  const save = async (name: string) => {
    setNaming(false);
    try {
      await backend.templateCreate({ name, ...current() });
      void refresh();
      toast(t("webmail.templates.saved"));
    } catch (e) { toast(composeErrorText(t, e)); }
  };
  const remove = async (id: string) => {
    try { await backend.templateDelete(id); void refresh(); }
    catch (e) { toast(composeErrorText(t, e)); }
  };
  const list = templatesQ.data ?? [];

  return (
    <div className="tpl-wrap">
      <button className="chipbtn" onClick={() => setOpen((v) => !v)} title={t("webmail.templates.title")}><IcSparkle size={14} /> {t("webmail.templates.short")}</button>
      {open && (
        <>
          <div className="menu-backdrop" onClick={() => setOpen(false)} />
          <div className="tpl-menu">
            <div className="tpl-menu-head">{t("webmail.templates.title")}</div>
            {templatesQ.isError
              ? <div className="tpl-empty">{t("webmail.compose.templatesError")}</div>
              : templatesQ.isSuccess && list.length === 0 && <div className="tpl-empty">{t("webmail.templates.empty")}</div>}
            {list.map((tpl) => (
              <div key={tpl.id} className="tpl-row">
                <button className="tpl-pick" onClick={() => { onInsert(tpl); setOpen(false); }}>{tpl.name}</button>
                <button className="tpl-del" title={t("common.delete")} onClick={() => void remove(tpl.id)}><IcTrash size={13} /></button>
              </div>
            ))}
            {naming
              ? <ComposePrompt label={t("webmail.templates.namePrompt")} confirmLabel={t("common.save")}
                  onConfirm={(name) => void save(name)} onCancel={() => setNaming(false)} />
              : <button className="tpl-save" onClick={() => setNaming(true)}>{t("webmail.templates.saveCurrent")}</button>}
          </div>
        </>
      )}
    </div>
  );
}
