import { describe, expect, it } from "vitest";
import type { ChatChannel, ChatMessage } from "./backend";
import { addTyping, clearTyping, nextExpiry, pruneTyping, typingLabel, typingNames, TYPING_TTL_MS } from "./chatTyping";
import { byActivity, chatUnreadTotal, filterConversations, sidebarSections, stableOrder, titleWithCount } from "./chatRail";
import { applyMessageToChannels, mentionsMe } from "./chatChannelPatch";
import { alertBody, chatAlert } from "./chatAlerts";
import { replaceTemp } from "./chatCache";
import { matchPending, pendingMessage } from "./chatOutbox";
import { snippet, searchEnabled } from "./chatSearch";
import { buildOutgoing, lastEditable } from "./useComposerSend";

const chan = (id: string, o: Partial<ChatChannel> = {}): ChatChannel => ({ id, kind: "public", name: id, topic: "", ...o });
const base: ChatMessage = {
  id: "", channel_id: "c1", user_id: "u2", parent_id: "", body: "hi", author: "Bea", author_email: "b@x.io",
  deleted: false, edited_at: "", created_at: "2026-01-01T10:00:00Z", reply_count: 0, reactions: [], attachments: [],
};
const msg = (o: Partial<ChatMessage> = {}): ChatMessage => ({ ...base, id: "m1", ...o });

describe("typing store", () => {
  it("keeps one entry per author and conversation, and expires each on its own", () => {
    let s = addTyping({}, "c1", "u1", "Ana", 0);
    s = addTyping(s, "c1", "u2", "Bea", 1000);
    s = addTyping(s, "c1", "u1", "Ana", 2000); // refresh, no duplicate
    expect(typingNames(s, "c1")).toEqual(["Ana", "Bea"]);
    expect(nextExpiry(s)).toBe(1000 + TYPING_TTL_MS);
    s = pruneTyping(s, 1000 + TYPING_TTL_MS);
    expect(typingNames(s, "c1")).toEqual(["Ana"]);
  });
  it("ends at once when the author's message arrives", () => {
    const s = clearTyping(addTyping({}, "c1", "u1", "Ana", 0), "c1", "u1");
    expect(typingNames(s, "c1")).toEqual([]);
    expect(nextExpiry(s)).toBeNull();
  });
  it("labels one, two and several authors", () => {
    expect(typingLabel([])).toBeNull();
    expect(typingLabel(["A"])?.key).toBe("chat.typing");
    expect(typingLabel(["A", "B"])).toEqual({ key: "chat.live.typingTwo", values: { a: "A", b: "B" } });
    expect(typingLabel(["A", "B", "C"])?.key).toBe("chat.live.typingMany");
  });
});

describe("sidebar", () => {
  const list = [
    chan("b", { last_message_at: "2026-01-01T09:00:00Z" }),
    chan("a", { last_message_at: null }),
    chan("d", { kind: "dm", last_message_at: "2026-01-01T11:00:00Z" }),
    chan("s", { starred: true }),
    chan("c", { last_message_at: "2026-01-01T10:00:00Z" }),
  ];
  it("groups favorites, channels and DMs, most recent first, by name without activity", () => {
    const s = sidebarSections(list);
    expect(s.favorites.map((c) => c.id)).toEqual(["s"]);
    expect(s.channels.map((c) => c.id)).toEqual(["c", "b", "a"]);
    expect(s.dms.map((c) => c.id)).toEqual(["d"]);
    expect([chan("y"), chan("x")].sort(byActivity).map((c) => c.id)).toEqual(["x", "y"]);
  });
  it("keeps the order while frozen; new rows go on top, removed rows drop out", () => {
    expect(stableOrder(null, ["a", "b"])).toEqual(["a", "b"]);
    expect(stableOrder(["a", "b", "c"], ["c", "n", "a"])).toEqual(["n", "a", "c"]);
  });
  it("filters the quick switcher by name, ignoring accents and case", () => {
    expect(filterConversations([chan("1", { name: "Caf\u00e9 Team" }), chan("2", { name: "General" })], "CAFE").map((c) => c.id)).toEqual(["1"]);
  });
});

describe("unread totals", () => {
  it("excludes muted conversations and formats the title", () => {
    expect(chatUnreadTotal([chan("a", { unread: 2 }), chan("b", { unread: 5, notif_pref: "none" }), chan("c")])).toBe(2);
    expect(chatUnreadTotal(undefined)).toBe(0);
    expect(titleWithCount("Beskos", 3)).toBe("(3) Beskos");
    expect(titleWithCount("Beskos", 0)).toBe("Beskos");
    expect(titleWithCount("Beskos", 120)).toBe("(99+) Beskos");
  });
});

describe("channel list patch", () => {
  const data = { channels: [chan("c1", { unread: 1, last_message_at: "2026-01-01T09:00:00Z" })], discover: [] };
  it("counts a message from someone else and moves the activity time", () => {
    const r = applyMessageToChannels(data, msg({ mentions: ["me"] }), "me", null)!;
    expect(r.channels[0]).toMatchObject({ unread: 2, mention_count: 1, last_message_at: base.created_at });
  });
  it("does not count my own message, the conversation being read, or a thread reply as unread", () => {
    expect(applyMessageToChannels(data, msg({ user_id: "me" }), "me", null)!.channels[0].unread).toBe(1);
    expect(applyMessageToChannels(data, msg(), "me", "c1")!.channels[0].unread).toBe(1);
    expect(applyMessageToChannels(data, msg({ parent_id: "p" }), "me", null)!.channels[0].unread).toBe(1);
  });
  it("asks for a refetch for an unknown conversation", () => {
    expect(applyMessageToChannels(data, msg({ channel_id: "zz" }), "me", null)).toBeNull();
  });
  it("detects mentions from the fields, never from the text", () => {
    expect(mentionsMe(msg({ mentions_all: true }), "me")).toBe(true);
    expect(mentionsMe(msg({ mentions: ["me"] }), "me")).toBe(true);
    expect(mentionsMe(msg({ mentions_all: false, body: "@channel" }), "me")).toBe(false);
    expect(mentionsMe(msg({ mentions_all: true, user_id: "me" }), "me")).toBe(false);
    expect(mentionsMe(msg({ mentions_all: true, mentions_me: false }), "me")).toBe(false);
    expect(mentionsMe(msg(), "me")).toBe(false);
  });
});

describe("alerts", () => {
  const ctx = { myId: "me", presence: "active", openChannelId: null, hidden: false };
  it("alerts for DMs and mentions only", () => {
    expect(chatAlert(msg(), chan("c1", { kind: "dm" }), ctx)).toEqual({ kind: "dm", sound: true });
    expect(chatAlert(msg({ mentions: ["me"] }), chan("c1"), ctx)?.kind).toBe("mention");
    expect(chatAlert(msg(), chan("c1"), ctx)).toBeNull();
  });
  it("stays quiet for my own messages, muted or open conversations, and DND", () => {
    const dm = chan("c1", { kind: "dm" });
    expect(chatAlert(msg({ user_id: "me" }), dm, ctx)).toBeNull();
    expect(chatAlert(msg(), { ...dm, notif_pref: "none" }, ctx)).toBeNull();
    expect(chatAlert(msg(), dm, { ...ctx, openChannelId: "c1" })).toBeNull();
    expect(chatAlert(msg(), dm, { ...ctx, openChannelId: "c1", hidden: true })).not.toBeNull();
    expect(chatAlert(msg(), dm, { ...ctx, presence: "dnd" })).toBeNull();
    expect(chatAlert(msg(), dm, { ...ctx, presence: "away" })?.sound).toBe(false);
  });
  it("shortens the body or names the attachment", () => {
    expect(alertBody(msg({ body: "x".repeat(200) }), 10)).toHaveLength(10);
    expect(alertBody(msg({ body: "", attachments: [{ file_id: "f", name: "a.pdf", size: 1 }] }))).toBe("a.pdf");
  });
});

describe("optimistic send", () => {
  const me = { id: "me", name: "Me", email: "me@x.io" };
  const out = { channelId: "c1", parentId: "", body: "hello", mentions: [], attachments: [] };
  const temp = pendingMessage(out, me, "tmp-1", new Date("2026-01-01T10:05:00Z"));
  const server = msg({ id: "s1", user_id: "me", body: "hello", created_at: "2026-01-01T10:05:01Z" });
  it("builds a pending row authored by me", () => {
    expect(temp).toMatchObject({ id: "tmp-1", pending: true, author_email: "me@x.io", user_id: "me" });
  });
  it("replaces the temporary row with the server's message, in order", () => {
    const older = msg({ id: "m0", created_at: "2026-01-01T10:00:00Z" });
    expect(replaceTemp([older, temp], "tmp-1", server).map((m) => m.id)).toEqual(["m0", "s1"]);
  });
  it("does not duplicate when the socket echo arrived first", () => {
    expect(replaceTemp([temp, server], "tmp-1", server).map((m) => m.id)).toEqual(["s1"]);
  });
  it("matches a socket echo to its pending row by conversation, thread and text", () => {
    const entries = [{ ...out, tempId: "tmp-1", userId: "me" }];
    expect(matchPending(entries, server)).toBe("tmp-1");
    expect(matchPending(entries, { ...server, body: "other" })).toBeNull();
    expect(matchPending([{ ...entries[0], serverId: "s1" }], server)).toBeNull();
  });
});

describe("composer helpers", () => {
  it("applies slash commands and keeps only mentions still in the text", () => {
    const members = [{ user_id: "u1", email: "a@x.io", name: "Ana", role: "" }, { user_id: "u2", email: "b@x.io", name: "Bea", role: "" }];
    const o = buildOutgoing("c1", "p", "/shrug @Ana", [], members, new Set(["u1", "u2"]))!;
    expect(o.body).toBe("@Ana ¯\\_(ツ)_/¯");
    expect(o.mentions).toEqual(["u1"]);
    expect(o.parentId).toBe("p");
    expect(buildOutgoing("c1", "", "   ", [], [], new Set())).toBeNull();
  });
  it("finds my last editable message", () => {
    const list = [msg({ id: "a", user_id: "me" }), msg({ id: "b" }), msg({ id: "tmp-x", user_id: "me", pending: true })];
    expect(lastEditable(list, { id: "me" })?.id).toBe("a");
    expect(lastEditable([msg({ id: "a", user_id: "me", deleted: true })], { id: "me" })).toBeUndefined();
  });
});

describe("search", () => {
  it("needs one character in a conversation and two across all", () => {
    expect(searchEnabled("a")).toBe(false);
    expect(searchEnabled(" ab ")).toBe(true);
  });
  it("cuts the text around the match", () => {
    const s = snippet("x".repeat(100) + " Budget review " + "y".repeat(100), "budget", 40);
    expect(s.match).toBe("Budget");
    expect(s.before.startsWith("…")).toBe(true);
    expect(s.after.endsWith("…")).toBe(true);
    expect(snippet("no hit", "zzz")).toEqual({ before: "no hit", match: "", after: "" });
  });
});
