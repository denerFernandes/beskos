import { useTranslation } from "react-i18next";
import { IcPaperclip, IcSparkle, IcLink, IcImage } from "../panel/icons";

// The composer's formatting toolbar. Buttons act on mouse-down with preventDefault so the
// editor keeps its selection; commands go back to the composer through the callbacks.
export function ComposeToolbar({ aiOpen, onFormat, onColor, onLink, onImage, onEmoji, onAttach, onAI, saveSelection }: {
  aiOpen: boolean;
  onFormat: (cmd: string, val?: string) => void;
  onColor: (color: string) => void;
  onLink: () => void;
  onImage: () => void;
  onEmoji: (anchor: DOMRect) => void;
  onAttach: () => void;
  onAI: () => void;
  saveSelection: () => void;
}) {
  const { t } = useTranslation();
  const act = (fn: () => void) => (e: React.MouseEvent) => { e.preventDefault(); fn(); };
  const fmt = (cmd: string, val?: string) => act(() => onFormat(cmd, val));
  return (
    <div className="tools">
      <button title={t("webmail.compose.fmt.bold")} onMouseDown={fmt("bold")}><b>B</b></button>
      <button title={t("webmail.compose.fmt.italic")} onMouseDown={fmt("italic")}><i>I</i></button>
      <button title={t("webmail.compose.fmt.underline")} onMouseDown={fmt("underline")} style={{ textDecoration: "underline" }}>U</button>
      <label className="color-btn" title={t("webmail.compose.textColor")} onMouseDown={saveSelection}>
        <b style={{ borderBottom: "3px solid currentColor", lineHeight: 1 }}>A</b>
        <input type="color" onChange={(e) => onColor(e.target.value)} />
      </label>
      <span className="sep" />
      <button title={t("webmail.compose.fmt.bulletList")} onMouseDown={fmt("insertUnorderedList")}>☰</button>
      <button title={t("webmail.compose.fmt.numberedList")} onMouseDown={fmt("insertOrderedList")}>№</button>
      <button title={t("webmail.compose.fmt.quote")} onMouseDown={fmt("formatBlock", "blockquote")}>❝</button>
      <button title={t("webmail.compose.fmt.clear")} onMouseDown={fmt("removeFormat")}>⌫</button>
      <span className="sep" />
      <button title={t("webmail.compose.insertLink")} onMouseDown={act(() => { saveSelection(); onLink(); })}><IcLink size={15} /></button>
      <button title={t("webmail.compose.insertImage")} onMouseDown={act(() => { saveSelection(); onImage(); })}><IcImage size={15} /></button>
      <button title={t("webmail.compose.emoji")}
        onMouseDown={(e) => { e.preventDefault(); saveSelection(); onEmoji((e.currentTarget as HTMLElement).getBoundingClientRect()); }}>😊</button>
      <span className="sep" />
      <button title={t("webmail.compose.attach")} onMouseDown={act(onAttach)}><IcPaperclip size={15} /></button>
      <button title={t("webmail.ai.writeWithAI")} className={aiOpen ? "on" : ""} onMouseDown={act(() => { saveSelection(); onAI(); })}><IcSparkle size={15} /></button>
    </div>
  );
}
