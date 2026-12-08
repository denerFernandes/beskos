import { describe, expect, it } from "vitest";
import type { ChatMessage } from "./backend";
import { applyReaction, clashesWithGeneral, normalizeLinkUrl } from "./chatUtils";

describe("normalizeLinkUrl", () => {
  it("prepends https when the scheme is missing", () => {
    expect(normalizeLinkUrl("www.x.com")).toBe("https://www.x.com/");
    expect(normalizeLinkUrl("localhost:3000")).toBe("https://localhost:3000/");
  });
  it("keeps http and https", () => {
    expect(normalizeLinkUrl("http://a.com/p")).toBe("http://a.com/p");
  });
  it("rejects other schemes and empty input", () => {
    expect(normalizeLinkUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeLinkUrl("data:text/html,x")).toBeNull();
    expect(normalizeLinkUrl("   ")).toBeNull();
  });
});

describe("applyReaction", () => {
  const m = { id: "m1", reactions: [{ emoji: "👍", count: 1, mine: false, users: ["u2"], user_names: ["Bea"] }] } as unknown as ChatMessage;
  it("replaces the emoji's state from a socket event", () => {
    const r = applyReaction(m, { emoji: "👍", userId: "u3", remove: false, users: ["u2", "u3", "me"], userNames: ["Bea", "Cid", "Me"] }, "me");
    expect(r.reactions[0]).toEqual({ emoji: "👍", count: 3, mine: true, users: ["u2", "u3", "me"], user_names: ["Bea", "Cid", "Me"] });
    expect(applyReaction(m, { emoji: "👍", userId: "u2", remove: true, users: [] }, "me").reactions).toEqual([]);
  });
  it("applies a local change incrementally and ignores its echo", () => {
    const r = applyReaction(m, { emoji: "👍", userId: "me", userName: "Me", remove: false }, "me");
    expect(r.reactions[0]).toMatchObject({ count: 2, mine: true, user_names: ["Bea", "Me"] });
    expect(applyReaction(r, { emoji: "👍", userId: "me", remove: false }, "me")).toBe(r);
    expect(applyReaction(r, { emoji: "👍", userId: "me", remove: true }, "me").reactions[0]).toMatchObject({ count: 1, mine: false, user_names: ["Bea"] });
  });
});

describe("clashesWithGeneral", () => {
  it("compares trimmed and case-insensitively", () => {
    expect(clashesWithGeneral(" geral ", "Geral")).toBe(true);
    expect(clashesWithGeneral("Geral 2", "Geral")).toBe(false);
  });
});
