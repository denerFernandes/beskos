import { type ChatMessage } from "./backend";
import { SHORTCODES } from "./emoji";


// File size in kilobytes or megabytes, formatted by Intl for the given locale.
export function formatFileSize(bytes: number, locale: string): string {
  const mb = bytes >= 1 << 20;
  const value = mb ? bytes / (1 << 20) : Math.max(1, Math.round(bytes / 1024));
  return new Intl.NumberFormat(locale, { style: "unit", unit: mb ? "megabyte" : "kilobyte", maximumFractionDigits: mb ? 1 : 0 }).format(value);
}

// Normalizes a user-typed link: trims, prepends https:// when no scheme is present, and accepts only
// http/https. Returns null for anything else (javascript:, data:, empty, malformed).
export function normalizeLinkUrl(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(v) && !/^[^/]+:\d+(\/|$)/.test(v) ? v : `https://${v.replace(/^\/\//, "")}`;
  try {
    const u = new URL(withScheme);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch { return null; }
}

// The default channel is stored as "General" and shown as t("chat.generalName"). Another channel
// named like that translation would show as a second, identical row, so the create and rename
// forms refuse it as the backend refuses a taken name.
export function clashesWithGeneral(name: string, generalName: string): boolean {
  return name.trim().toLowerCase() === generalName.trim().toLowerCase();
}

// Quick reactions: the few that cover 90% of cases. The rest comes from the full picker.
export const QUICK = ["👍", "❤️", "😄", "🎉", "👀", "🙏", "🔥", "✅"];

// "Call" convention: a system message that the frontend renders as a joining card.
export const CALL_RE = /^📞 __call__ (video|audio) (\S+)$/;

export const callBody = (mode: "video" | "audio", room: string) => `📞 __call__ ${mode} ${room}`;

export function parseCall(body: string): { mode: "video" | "audio"; room: string } | null {
  const m = CALL_RE.exec(body);
  return m ? { mode: m[1] as "video" | "audio", room: m[2] } : null;
}

// applyShortcodes swaps ":shortcut: " or ":) " for the emoji, only after the trailing space.
export function applyShortcodes(v: string): string {
  if (!v.endsWith(" ")) return v;
  const body = v.slice(0, -1);
  for (const [code, ch] of Object.entries(SHORTCODES)) {
    if (body.endsWith(code)) return body.slice(0, -code.length) + ch + " ";
  }
  return v;
}

export const SLASH_COMMANDS: { key: string; desc: string; args?: string }[] = [
  { key: "task", desc: "chat.cmdTaskDesc" },
  { key: "me", desc: "chat.cmdMeDesc", args: "chat.cmdMeArgs" },
  { key: "shrug", desc: "chat.cmdShrugDesc" },
  { key: "tableflip", desc: "chat.cmdTableflipDesc" },
  { key: "unflip", desc: "chat.cmdUnflipDesc" },
];

export function applySlash(body: string): string {
  const m = /^\/(\w+)(?:\s+([\s\S]*))?$/.exec(body);
  if (!m) return body;
  const cmd = m[1].toLowerCase();
  const rest = (m[2] || "").trim();
  switch (cmd) {
    case "shrug": return (rest ? rest + " " : "") + "¯\\_(ツ)_/¯";
    case "me": return rest ? "_" + rest + "_" : body;
    case "tableflip": return (rest ? rest + " " : "") + "(╯°□°)╯︵ ┻━┻";
    case "unflip": return (rest ? rest + " " : "") + "┬─┬ノ( º _ ºノ)";
    default: return body;
  }
}

// Client-side slash-commands (Slack-style): transform the text before sending. Unknown commands
// pass through as plain text. `/me` and `/shrug` are the useful ones; the flips are just for fun.
// Commands available in the composer. `menu` is what the "/" list shows; the text ones are applied
// on send (applySlash), and /task opens the task picker.
// Formatting bar visibility (per device, like Slack).
export const LS_FMT = "mailin.chat.fmtbar";

// Quick time options (schedule send / remind me), Slack-style.
export function quickTimes(t: (k: string) => string): { label: string; date: Date }[] {
  const now = Date.now();
  const tomorrow9 = new Date(); tomorrow9.setDate(tomorrow9.getDate() + 1); tomorrow9.setHours(9, 0, 0, 0);
  return [
    { label: t("chat.in30m"), date: new Date(now + 30 * 60000) },
    { label: t("chat.in1h"), date: new Date(now + 60 * 60000) },
    { label: t("chat.in3h"), date: new Date(now + 180 * 60000) },
    { label: t("chat.tomorrow9"), date: tomorrow9 },
  ];
}

// A reaction change: the reactor and, from the socket event, the emoji's full state after it.
export interface ReactionChange { emoji: string; userId: string; userName?: string; remove: boolean; users?: string[]; userNames?: string[] }

// Applies a reaction change to a message without refetching the channel. A socket event carries the
// emoji's complete `users` / `user_names`, which replace the cached state (so a missed or repeated
// event cannot leave a wrong count). Without them (the optimistic local click) the change is applied
// incrementally and is idempotent via membership in `users`. `mine` is recomputed with the current
// user's id, so it works for whichever member receives the event.
export function applyReaction(m: ChatMessage, ch: ReactionChange, myId: string): ChatMessage {
  const reactions = [...(m.reactions ?? [])];
  const idx = reactions.findIndex((r) => r.emoji === ch.emoji);
  if (ch.users) {
    if (ch.users.length === 0) {
      if (idx < 0) return m;
      reactions.splice(idx, 1);
      return { ...m, reactions };
    }
    const next = { emoji: ch.emoji, users: ch.users, user_names: ch.userNames ?? [], count: ch.users.length, mine: !!myId && ch.users.includes(myId) };
    if (idx < 0) reactions.push(next); else reactions[idx] = next;
    return { ...m, reactions };
  }
  const { emoji, userId, remove } = ch;
  if (remove) {
    if (idx < 0 || !reactions[idx].users.includes(userId)) return m; // already removed: no-op
    const r = reactions[idx];
    const keep = r.users.map((u, i) => [u, r.user_names?.[i] ?? ""] as const).filter(([u]) => u !== userId);
    if (keep.length === 0) reactions.splice(idx, 1);
    else reactions[idx] = { ...r, users: keep.map(([u]) => u), user_names: keep.map(([, n]) => n), count: keep.length, mine: keep.some(([u]) => u === myId) };
  } else if (idx < 0) {
    reactions.push({ emoji, users: [userId], user_names: [ch.userName ?? ""], count: 1, mine: userId === myId });
  } else {
    const r = reactions[idx];
    if (r.users.includes(userId)) return m; // the echo of our own action
    const users = [...r.users, userId];
    reactions[idx] = { ...r, users, user_names: [...(r.user_names ?? []), ch.userName ?? ""], count: users.length, mine: users.includes(myId) };
  }
  return { ...m, reactions };
}
