import { describe, it, expect } from "vitest";
import { performMailOp, opLeavesView, opMessage, type ActionService } from "./mailActions";

// A fake MailService that records every call in order.
function fakeService() {
  const log: string[] = [];
  const svc: ActionService = {
    moveMany: async (ids, dest, junk) => { log.push(`move ${ids.join(",")} -> ${dest}${junk === undefined ? "" : ` junk=${junk}`}`); },
    markReadMany: async (ids, read) => { log.push(`read ${ids.join(",")} ${read}`); },
    setStarredMany: async (ids, on) => { log.push(`star ${ids.join(",")} ${on}`); },
    deleteMany: async (ids) => { log.push(`destroy ${ids.join(",")}`); },
    ensureArchiveMailbox: async () => { log.push("ensure archive"); return "arch"; },
    ensureSnoozedMailbox: async () => "snz",
    conversationIds: async (ids) => ids,
  };
  return { svc, log };
}

const ctx = (log: string[]) => ({
  archiveId: null, trashId: "trash",
  snooze: async (id: string) => { log.push(`snooze ${id}`); },
});

describe("performMailOp", () => {
  it("applies the action to every message of the conversation in one call", async () => {
    const { svc, log } = fakeService();
    await performMailOp(svc, { kind: "trash" }, ["m1", "m2"], ctx(log));
    await performMailOp(svc, { kind: "read", on: true }, ["m1", "m2"], ctx(log));
    expect(log).toEqual(["move m1,m2 -> trash", "read m1,m2 true"]);
  });

  it("creates the Archive folder on demand", async () => {
    const { svc, log } = fakeService();
    await performMailOp(svc, { kind: "archive" }, ["m1"], ctx(log));
    expect(log).toEqual(["ensure archive", "move m1 -> arch"]);
  });

  it("registers every snoozed message before moving them", async () => {
    const { svc, log } = fakeService();
    await performMailOp(svc, { kind: "snooze", wake: new Date("2027-01-01T08:00:00Z") }, ["m1", "m2"], ctx(log));
    expect(log).toEqual(["snooze m1", "snooze m2", "move m1,m2 -> snz"]);
  });

  it("does not move when a snooze registration fails", async () => {
    const { svc, log } = fakeService();
    const failing = { ...ctx(log), snooze: async () => { throw new Error("HTTP 500"); } };
    await expect(performMailOp(svc, { kind: "snooze", wake: new Date() }, ["m1"], failing)).rejects.toThrow();
    expect(log).toEqual([]);
  });

  it("fails without a Trash folder instead of reporting success", async () => {
    const { svc, log } = fakeService();
    await expect(performMailOp(svc, { kind: "trash" }, ["m1"], { ...ctx(log), trashId: null })).rejects.toThrow();
  });

  it("does nothing for an empty list", async () => {
    const { svc, log } = fakeService();
    await performMailOp(svc, { kind: "destroy" }, [], ctx(log));
    expect(log).toEqual([]);
  });
});

describe("opLeavesView / opMessage", () => {
  it("closes the reader for actions that take the conversation out of the view", () => {
    expect(opLeavesView({ kind: "archive" })).toBe(true);
    expect(opLeavesView({ kind: "read", on: false })).toBe(true);
    expect(opLeavesView({ kind: "read", on: true })).toBe(false);
    expect(opLeavesView({ kind: "star", on: true })).toBe(false);
  });

  it("picks the spam messages from the junk flag", () => {
    expect(opMessage({ kind: "move", dest: "j", junk: true })).toBe("webmail.markedSpam");
    expect(opMessage({ kind: "move", dest: "i", junk: false })).toBe("webmail.markedNotSpam");
    expect(opMessage({ kind: "move", dest: "f" })).toBe("webmail.moved");
    expect(opMessage({ kind: "read", on: true })).toBeNull();
  });
});
