import { Avatar } from "./Avatar";
import type { ChatMember } from "./backend";

export interface SpecialMention { key: string; desc: string }

// Suggestion list for "@": @channel/@here first, then members. `index` is the highlighted row.
export function MentionMenu({ specials, members, index, onHover, onPickSpecial, onPickMember }: {
  specials: SpecialMention[]; members: ChatMember[]; index: number;
  onHover: (i: number) => void; onPickSpecial: (key: string) => void; onPickMember: (m: ChatMember) => void;
}) {
  return (
    <div className="mention-pop" role="listbox">
      {specials.map((o, i) => (
        <button key={o.key} role="option" aria-selected={i === index} className={i === index ? "on" : ""}
          onMouseEnter={() => onHover(i)} onMouseDown={(e) => { e.preventDefault(); onPickSpecial(o.key); }}>
          <span className="av special">@</span>
          <span className="nm">@{o.key}</span><span className="em">{o.desc}</span>
        </button>
      ))}
      {members.map((m, j) => {
        const i = specials.length + j;
        return (
          <button key={m.user_id} role="option" aria-selected={i === index} className={i === index ? "on" : ""}
            onMouseEnter={() => onHover(i)} onMouseDown={(e) => { e.preventDefault(); onPickMember(m); }}>
            <Avatar name={m.name} email={m.email} userId={m.user_id} size={28} />
            <span className="nm">{m.name || m.email}</span><span className="em">{m.email}</span>
          </button>
        );
      })}
    </div>
  );
}
