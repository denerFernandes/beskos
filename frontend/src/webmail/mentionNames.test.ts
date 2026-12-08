import { describe, expect, it } from "vitest";
import { knownMentionAt, mentionsUser, myMemberId, sortMentionNames } from "./mentionNames";
import { reactionIsMine, reactionTooltip } from "./reactionTooltip";

describe("knownMentionAt", () => {
  const names = sortMentionNames(["Ana", "Ana Maria", "João Silva", "Zoë"]); // lang:ok
  it("prefers the longest name", () => {
    expect(knownMentionAt("hi @Ana Maria, ok", 3, names)).toBe("@Ana Maria");
  });
  it("matches accented names, case-insensitively", () => {
    expect(knownMentionAt("@joão silva!", 0, names)).toBe("@joão silva"); // lang:ok
    expect(knownMentionAt("@Zoë", 0, names)).toBe("@Zoë");
  });
  it("requires a word boundary after the name", () => {
    expect(knownMentionAt("@Anabel", 0, names)).toBeNull();
    expect(knownMentionAt("@Ana.", 0, names)).toBe("@Ana");
  });
  it("returns null for unknown names or a non-@ position", () => {
    expect(knownMentionAt("@Bob", 0, names)).toBeNull();
    expect(knownMentionAt("Ana", 0, names)).toBeNull();
  });
});

describe("mentions", () => {
  it("sortMentionNames dedupes and orders by length", () => {
    expect(sortMentionNames(["ana", "Ana", " Ana Maria ", ""])).toEqual(["Ana Maria", "ana"]);
  });
  it("mentionsUser covers direct and @all", () => {
    expect(mentionsUser({ mentions: ["u1"] }, "u1")).toBe(true);
    expect(mentionsUser({ mentions: ["u2"] }, "u1")).toBe(false);
    expect(mentionsUser({ mentions_all: true }, undefined)).toBe(true);
    expect(mentionsUser({}, "u1")).toBe(false);
  });
  it("myMemberId matches the email case-insensitively", () => {
    expect(myMemberId([{ email: "A@x.io", user_id: "u1" }], "a@x.io")).toBe("u1");
  });
});

describe("reactions", () => {
  it("lists up to ten names then +N", () => {
    const user_names = Array.from({ length: 13 }, (_, i) => `P${i + 1}`);
    expect(reactionTooltip({ user_names })).toBe("P1, P2, P3, P4, P5, P6, P7, P8, P9, P10 +3");
    expect(reactionTooltip({ user_names: ["Ana", "Bia"] })).toBe("Ana, Bia");
    expect(reactionTooltip({})).toBe("");
  });
  it("marks mine from the flag or the users list", () => {
    expect(reactionIsMine({ mine: false, users: ["u1"] }, "u1")).toBe(true);
    expect(reactionIsMine({ mine: true, users: [] }, undefined)).toBe(true);
    expect(reactionIsMine({ mine: false, users: ["u2"] }, "u1")).toBe(false);
  });
});
