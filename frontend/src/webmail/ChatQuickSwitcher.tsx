import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChatChannel } from "./backend";
import { filterConversations } from "./chatRail";

// Ctrl/Cmd+K: jump to a conversation by typing part of its name.
export function ChatQuickSwitcher({ channels, onPick, onClose }: { channels: ChatChannel[]; onPick: (id: string) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const list = useMemo(() => filterConversations(channels, q), [channels, q]);
  const sel = Math.min(idx, Math.max(list.length - 1, 0));
  const pick = (c: ChatChannel | undefined) => { if (c) { onPick(c.id); onClose(); } };

  return (
    <div className="tk-bg open" onMouseDown={onClose}>
      <div className="tk chat-switcher" role="dialog" aria-label={t("chat.sidebar.switcherTitle")} onMouseDown={(e) => e.stopPropagation()}>
        <input autoFocus value={q} placeholder={t("chat.sidebar.switcherPh")} aria-label={t("chat.sidebar.switcherPh")}
          onChange={(e) => { setQ(e.target.value); setIdx(0); }}
          onKeyDown={(e) => {
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
            else if (e.key === "ArrowDown") { e.preventDefault(); setIdx((sel + 1) % Math.max(list.length, 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setIdx((sel - 1 + list.length) % Math.max(list.length, 1)); }
            else if (e.key === "Enter") { e.preventDefault(); pick(list[sel]); }
          }} />
        <div className="chat-switcher-list" role="listbox">
          {list.length === 0 ? <div className="chat-empty">{t("chat.sidebar.switcherEmpty")}</div>
            : list.map((c, i) => (
              <button key={c.id} role="option" aria-selected={i === sel} className={"chan" + (i === sel ? " on" : "")}
                onMouseEnter={() => setIdx(i)} onClick={() => pick(c)}>
                <span className="hash">{c.kind === "dm" ? "@" : "#"}</span><span className="cn">{c.name}</span>
              </button>
            ))}
        </div>
      </div>
    </div>
  );
}
