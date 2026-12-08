import type { ChatReaction } from "./backend";
import { customEmojiUrl } from "./customEmoji";
import { reactionIsMine, reactionTooltip } from "./reactionTooltip";

// A reaction is a unicode emoji or a workspace custom one (":name:"), which resolves to its image.
function ReactionGlyph({ emoji }: { emoji: string }) {
  const url = /^:[^:\s]+:$/.test(emoji) ? customEmojiUrl(emoji.slice(1, -1)) : undefined;
  return url ? <img className="cemoji" src={url} alt={emoji} title={emoji} /> : <>{emoji}</>;
}

// Reaction chips under a message. The tooltip lists who reacted; a chip is highlighted when it is mine.
export function ReactionChips({ reactions, myId, onToggle }: { reactions: ChatReaction[]; myId?: string; onToggle: (emoji: string, mine: boolean) => void }) {
  return (
    <div className="reacts">
      {reactions.map((r) => {
        const mine = reactionIsMine(r, myId);
        const who = reactionTooltip(r);
        return (
          <button key={r.emoji} className={"react" + (mine ? " mine" : "")} title={who || undefined} aria-pressed={mine} onClick={() => onToggle(r.emoji, mine)}>
            <ReactionGlyph emoji={r.emoji} /> {r.count}
          </button>
        );
      })}
    </div>
  );
}
