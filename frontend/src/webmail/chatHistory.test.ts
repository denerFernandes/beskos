import { describe, expect, it } from "vitest";
import type { ChatMessage } from "./backend";
import { appendNewer, fromLatest, fromWindow, isoMicros, mergeLatest, prependOlder, unreadDividerIndex, upsertLive } from "./chatHistory";

const base: ChatMessage = {
  id: "", channel_id: "c", user_id: "u1", parent_id: "", body: "", author: "Ana", author_email: "a@x.io",
  deleted: false, edited_at: "", created_at: "", reply_count: 0, reactions: [], attachments: [],
};
// Message n is created n minutes after 10:00.
const msg = (n: number, o: Partial<ChatMessage> = {}): ChatMessage =>
  ({ ...base, id: `m${n}`, created_at: new Date(Date.UTC(2026, 0, 1, 10, n)).toISOString(), ...o });
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => msg(a + i));
const ids = (ms: ChatMessage[]) => ms.map((m) => m.id);

describe("isoMicros", () => {
  it("keeps microseconds that Date.parse drops", () => {
    expect(isoMicros("2026-01-01T10:00:00.123456Z") - isoMicros("2026-01-01T10:00:00.123455Z")).toBe(1);
  });
  it("honours the offset", () => {
    expect(isoMicros("2026-01-01T10:00:00+01:00")).toBe(isoMicros("2026-01-01T09:00:00Z"));
  });
});

describe("mergeLatest", () => {
  it("keeps older pages when the latest page is refetched", () => {
    let h = fromLatest({ messages: range(50, 99), has_more: true });
    h = prependOlder(h, { messages: range(0, 49), has_more: false });
    const next = mergeLatest(h, { messages: range(52, 101), has_more: true });
    expect(ids(next.messages)).toEqual(ids(range(0, 101)));
    expect(next.hasOlder).toBe(false);
  });
  it("restarts from the page when it does not overlap (no gap)", () => {
    const h = fromLatest({ messages: range(0, 9), has_more: false });
    const next = mergeLatest(h, { messages: range(60, 109), has_more: true });
    expect(ids(next.messages)).toEqual(ids(range(60, 109)));
    expect(next.hasOlder).toBe(true);
  });
  it("keeps a socket insert newer than the page", () => {
    const h = upsertLive(fromLatest({ messages: range(0, 4), has_more: false }), msg(5));
    expect(ids(mergeLatest(h, { messages: range(0, 4), has_more: false }).messages)).toEqual(ids(range(0, 5)));
  });
  it("takes the fresh copy of a message", () => {
    const h = fromLatest({ messages: range(0, 2), has_more: false });
    const next = mergeLatest(h, { messages: [msg(0), msg(1, { body: "edited" }), msg(2)], has_more: false });
    expect(next.messages[1].body).toBe("edited");
  });
});

describe("windows", () => {
  it("reads has_newer and the thread parent from the window", () => {
    const h = fromWindow({ messages: range(10, 20), has_more: true, has_newer: true, focus_parent_id: "m15" }, "r1");
    expect(h).toMatchObject({ detached: true, hasNewer: true, hasOlder: true, focus: { id: "r1", parentId: "m15" } });
  });
  it("infers has_newer when the backend does not send it", () => {
    expect(fromWindow({ messages: range(0, 50), has_more: true }, "m25").hasNewer).toBe(true);
    expect(fromWindow({ messages: range(0, 30), has_more: true }, "m25").hasNewer).toBe(false);
  });
  it("re-attaches to the live tail when paging forward reaches the end", () => {
    let h = fromWindow({ messages: range(0, 50), has_more: false, has_newer: true }, "m25");
    h = appendNewer(h, { messages: range(51, 60), has_newer: false, has_more: false });
    expect(h.detached).toBe(false);
    expect(ids(h.messages)).toEqual(ids(range(0, 60)));
  });
  it("does not append live messages to a detached window", () => {
    const h = fromWindow({ messages: range(0, 50), has_more: false, has_newer: true }, "m25");
    expect(upsertLive(h, msg(90))).toBe(h);
  });
});

describe("unreadDividerIndex", () => {
  const mine = (m: ChatMessage) => m.author_email === "me@x.io";
  it("is the first message after the boundary", () => {
    expect(unreadDividerIndex(range(0, 5), isoMicros(msg(2).created_at), mine)).toBe(3);
  });
  it("shows when every loaded message is unread", () => {
    expect(unreadDividerIndex(range(5, 9), isoMicros(msg(1).created_at), mine)).toBe(0);
  });
  it("never sits above the reader's own message", () => {
    const ms = [...range(0, 3), msg(4, { author_email: "me@x.io" })];
    expect(unreadDividerIndex(ms, isoMicros(msg(1).created_at), mine)).toBe(-1);
    expect(unreadDividerIndex([...ms, msg(5)], isoMicros(msg(1).created_at), mine)).toBe(5);
  });
  it("counts a message marked unread (boundary 1µs before it)", () => {
    expect(unreadDividerIndex(range(0, 3), isoMicros(msg(2).created_at) - 1, mine)).toBe(2);
  });
  it("is -1 without a boundary", () => {
    expect(unreadDividerIndex(range(0, 3), null, mine)).toBe(-1);
  });
});
