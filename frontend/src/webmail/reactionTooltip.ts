import type { ChatReaction } from "./backend";

export const REACTION_TOOLTIP_MAX = 10;

/** Who reacted: the first ten names, then "+N" for the rest. Empty when the payload has no names. */
export function reactionTooltip(r: Pick<ChatReaction, "user_names">): string {
  const names = (r.user_names ?? []).filter(Boolean);
  const shown = names.slice(0, REACTION_TOOLTIP_MAX).join(", ");
  const rest = names.length - REACTION_TOOLTIP_MAX;
  return rest > 0 ? `${shown} +${rest}` : shown;
}

/** A chip is mine when the server says so or my id is among the reactors. */
export function reactionIsMine(r: Pick<ChatReaction, "mine" | "users">, myId?: string): boolean {
  return r.mine || (!!myId && !!r.users?.includes(myId));
}
