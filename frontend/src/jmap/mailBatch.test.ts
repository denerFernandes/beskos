import { describe, it, expect } from "vitest";
import { chunk, conversationMembers, maxObjects, MailActionError, runChunked, setFailures, DEFAULT_MAX_OBJECTS } from "./mailBatch";

describe("chunk", () => {
  it("splits into slices of at most `size`", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 3)).toEqual([]);
  });

  it("never loops on a zero or invalid size", () => {
    expect(chunk([1, 2], 0)).toEqual([[1], [2]]);
    expect(chunk([1, 2], NaN)).toEqual([[1], [2]]);
  });
});

describe("maxObjects", () => {
  const caps = { "urn:ietf:params:jmap:core": { maxObjectsInSet: 50, maxObjectsInGet: 0 } };

  it("reads the core capability", () => {
    expect(maxObjects(caps, "maxObjectsInSet")).toBe(50);
  });

  it("falls back when missing or not positive", () => {
    expect(maxObjects(caps, "maxObjectsInGet")).toBe(DEFAULT_MAX_OBJECTS);
    expect(maxObjects(undefined, "maxObjectsInSet")).toBe(DEFAULT_MAX_OBJECTS);
    expect(maxObjects({}, "maxObjectsInSet")).toBe(DEFAULT_MAX_OBJECTS);
  });
});

describe("setFailures", () => {
  it("lists refused ids per kind", () => {
    expect(setFailures({ notUpdated: { a: {}, b: {} } }, "update")).toEqual(["a", "b"]);
    expect(setFailures({ notUpdated: { a: {} } }, "destroy")).toEqual([]);
    expect(setFailures({ notDestroyed: null }, "destroy")).toEqual([]);
  });
});

describe("runChunked", () => {
  it("sends one request per chunk and resolves when everything applied", async () => {
    const sent: string[][] = [];
    await runChunked(["a", "b", "c", "d", "e"], 2, "update", async (part) => { sent.push(part); return { updated: {} }; });
    expect(sent).toEqual([["a", "b"], ["c", "d"], ["e"]]);
  });

  it("throws MailActionError with the refused ids (partial failure)", async () => {
    const err = await runChunked(["a", "b", "c"], 2, "destroy",
      async (part) => (part.includes("c") ? { notDestroyed: { c: { type: "notFound" } } } : { destroyed: part }))
      .catch((e) => e);
    expect(err).toBeInstanceOf(MailActionError);
    expect(err.failed).toEqual(["c"]);
    expect(err.total).toBe(3);
  });

  it("counts a failed chunk and every later chunk as failed, and stops sending", async () => {
    const sent: string[][] = [];
    const err = await runChunked(["a", "b", "c", "d", "e"], 2, "update", async (part) => {
      sent.push(part);
      if (part[0] === "c") throw new Error("HTTP 500");
      return {};
    }).catch((e) => e);
    expect(sent).toEqual([["a", "b"], ["c", "d"]]);
    expect(err.failed).toEqual(["c", "d", "e"]);
  });
});

describe("conversationMembers", () => {
  // Thread t1: two messages in the inbox and my reply in Sent. Thread t2: a single message.
  const threads = [{ id: "t1", emailIds: ["m1", "m2", "s1"] }, { id: "t2", emailIds: ["m3"] }];
  const boxes = new Map<string, Record<string, boolean>>([
    ["m1", { inbox: true }], ["m2", { inbox: true }], ["s1", { sent: true }], ["m3", { inbox: true }],
  ]);

  it("expands a row to the conversation's messages in the folder, leaving other folders alone", () => {
    expect(conversationMembers([{ id: "m2", threadId: "t1" }], threads, boxes, "inbox")).toEqual(["m2", "m1"]);
  });

  it("handles several rows at once without duplicates", () => {
    const rows = [{ id: "m2", threadId: "t1" }, { id: "m1", threadId: "t1" }, { id: "m3", threadId: "t2" }];
    expect(conversationMembers(rows, threads, boxes, "inbox")).toEqual(["m2", "m1", "m3"]);
  });

  it("without a folder (search) scopes to the row message's own folders", () => {
    expect(conversationMembers([{ id: "s1", threadId: "t1" }], threads, boxes, null)).toEqual(["s1"]);
    expect(conversationMembers([{ id: "m1", threadId: "t1" }], threads, boxes, null)).toEqual(["m1", "m2"]);
  });

  it("keeps a row the server did not return, so acting on it fails visibly", () => {
    expect(conversationMembers([{ id: "gone" }], threads, boxes, "inbox")).toEqual(["gone"]);
  });
});
