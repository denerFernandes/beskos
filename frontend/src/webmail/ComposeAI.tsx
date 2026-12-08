import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation } from "@tanstack/react-query";
import { backend } from "./backend";
import { toast } from "./toast";
import { Spinner } from "./Spinner";
import { IcSparkle, IcX } from "../panel/icons";

// Inline "Write with AI" panel: generates the body from scratch based on an instruction.
export function AICompose({ onUse, onClose }: { onUse: (text: string) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const [instruction, setInstruction] = useState("");
  const gen = useMutation({
    mutationFn: (tone: string) => backend.draft("", instruction, tone),
    onSuccess: (r) => onUse(r.draft),
    onError: (e) => toast((e as Error).message),
  });
  return (
    <div className="cmp-ai">
      <div className="cmp-ai-row">
        <IcSparkle size={15} />
        <input autoFocus value={instruction} placeholder={t("webmail.ai.composePlaceholder")}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && instruction.trim()) gen.mutate("neutro"); }} />
        <button className="chipbtn" disabled={!instruction.trim() || gen.isPending} onClick={() => gen.mutate("neutro")}>
          {gen.isPending ? <Spinner size={14} /> : t("webmail.ai.generate")}
        </button>
        <button className="ib" title={t("common.close")} onClick={onClose}><IcX size={14} /></button>
      </div>
    </div>
  );
}
