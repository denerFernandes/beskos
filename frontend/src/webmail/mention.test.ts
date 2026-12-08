import { describe, it, expect, beforeEach } from "vitest";
import { mentionQueryAt, applyMention } from "./mention";
import { findMentions } from "./richtext";
import { getDraft, setDraftText, setDraftAtts, addDraftAtt, clearDraft, draftKey } from "./chatDrafts";

describe("mentionQueryAt", () => {
  it("reads the query at the caret, not only at the end", () => {
    expect(mentionQueryAt("hi @Jo and more", 6)).toEqual({ query: "Jo", start: 3 });
    expect(mentionQueryAt("@", 1)).toEqual({ query: "", start: 0 });
  });
  it("is Unicode-aware", () => {
    expect(mentionQueryAt("hi @Joã", 7)?.query).toBe("Joã"); // lang:ok
    expect(mentionQueryAt("@李雷", 3)?.query).toBe("李雷");
  });
  it("ignores e-mail addresses and closed mentions", () => {
    expect(mentionQueryAt("a@b", 3)).toBeNull();
    expect(mentionQueryAt("@Ana ", 5)).toBeNull();
  });
});

describe("applyMention", () => {
  it("replaces the query before the caret and keeps the rest", () => {
    expect(applyMention("hi @Jo and more", 6, "João Silva")).toEqual({ text: "hi @João Silva  and more", caret: 15 }); // lang:ok
  });
});

describe("findMentions", () => {
  it("highlights accented names fully", () => {
    expect(findMentions("hello @João and @Zoë.")).toEqual(["@João", "@Zoë"]); // lang:ok
  });
});

describe("drafts", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    Object.assign(globalThis, { sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) } });
  });
  it("keeps text and attachments per conversation and thread", () => {
    const a = draftKey("c1"), b = draftKey("c1", "m9");
    setDraftText(a, "hello"); addDraftAtt(a, { file_id: "f", name: "x", size: 1 });
    expect(getDraft(a).text).toBe("hello");
    expect(getDraft(a).atts).toHaveLength(1);
    expect(getDraft(b).text).toBe("");
    expect(store.get("chat.draft:" + a)).toBe("hello");
  });
  it("clears on send", () => {
    const k = draftKey("c2");
    setDraftText(k, "x"); setDraftAtts(k, [{ file_id: "f", name: "x", size: 1 }]);
    clearDraft(k);
    expect(getDraft(k)).toEqual({ text: "", atts: [] });
    expect(store.has("chat.draft:" + k)).toBe(false);
  });
});
