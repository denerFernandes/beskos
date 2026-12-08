import { beforeEach, describe, expect, it } from "vitest";

import { clearNoteDraft, readNoteDraft, writeNoteDraft } from "./noteDrafts";

describe("note drafts", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    Object.assign(globalThis, {
      sessionStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    });
  });

  it("keeps a draft per note until cleared", () => {
    writeNoteDraft("a", { input: { title: "T", body_json: [] }, base: "2026-01-01T00:00:00Z" });
    expect(readNoteDraft("a")).toEqual({ input: { title: "T", body_json: [] }, base: "2026-01-01T00:00:00Z" });
    expect(readNoteDraft("b")).toBeNull();
    clearNoteDraft("a");
    expect(readNoteDraft("a")).toBeNull();
  });

  it("ignores a malformed entry", () => {
    sessionStorage.setItem("note.draft:x", "{not json");
    expect(readNoteDraft("x")).toBeNull();
    sessionStorage.setItem("note.draft:y", JSON.stringify({ base: "z" }));
    expect(readNoteDraft("y")).toBeNull();
  });
});
