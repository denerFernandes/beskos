import { describe, expect, it } from "vitest";
import type { ChatMessage } from "./backend";
import { authorKey, canEditRow, isGrouped } from "./chatGrouping";

const base: ChatMessage = {
  id: "1", channel_id: "c", user_id: "u1", parent_id: "", body: "hi", author: "Ana", author_email: "a@x.io",
  deleted: false, edited_at: "", created_at: "2026-01-01T10:00:00Z", reply_count: 0, reactions: [], attachments: [],
};
const msg = (o: Partial<ChatMessage>): ChatMessage => ({ ...base, ...o });

describe("isGrouped", () => {
  it("groups the same author within five minutes", () => {
    expect(isGrouped(msg({ created_at: "2026-01-01T10:04:00Z" }), base)).toBe(true);
  });
  it("breaks after five minutes", () => {
    expect(isGrouped(msg({ created_at: "2026-01-01T10:05:00Z" }), base)).toBe(false);
  });
  it("never groups without a previous row", () => {
    expect(isGrouped(base, undefined)).toBe(false);
  });
  it("breaks between a person and their bot", () => {
    expect(isGrouped(msg({ bot_name: "CI", created_at: "2026-01-01T10:01:00Z" }), base)).toBe(false);
    expect(isGrouped(base, msg({ bot_name: "CI", created_at: "2026-01-01T09:59:00Z" }))).toBe(false);
  });
  it("groups consecutive posts of the same bot, not of two bots", () => {
    const a = msg({ bot_name: "CI" });
    expect(isGrouped(msg({ bot_name: "CI", created_at: "2026-01-01T10:01:00Z" }), a)).toBe(true);
    expect(isGrouped(msg({ bot_name: "Deploy", created_at: "2026-01-01T10:01:00Z" }), a)).toBe(false);
  });
  it("breaks around a call card", () => {
    const call = msg({ body: "📞 __call__ video room1" });
    expect(isGrouped(msg({ created_at: "2026-01-01T10:01:00Z" }), call)).toBe(false);
    expect(isGrouped(call, base)).toBe(false);
  });
});

describe("authorKey / canEditRow", () => {
  it("separates bot from user", () => {
    expect(authorKey(base)).not.toBe(authorKey(msg({ bot_name: "CI" })));
  });
  it("never lets a bot row be edited", () => {
    expect(canEditRow({ bot_name: "CI" }, true)).toBe(false);
    expect(canEditRow({}, true)).toBe(true);
    expect(canEditRow({}, false)).toBe(false);
  });
});
