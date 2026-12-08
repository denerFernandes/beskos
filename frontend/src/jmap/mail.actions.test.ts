import { describe, it, expect } from "vitest";
import { MailService } from "./mail";
import { MailActionError, DEFAULT_MAX_OBJECTS } from "./mailBatch";
import type { JmapClient, MethodCall } from "./client";

// A fake JMAP server for the batch actions. `maxSet`/`maxGet` go into the session capabilities
// (undefined = not advertised); `refuse` ids come back in notUpdated / notDestroyed.
function fakeServer(opts: { maxSet?: number; maxGet?: number; sessionFails?: boolean; refuse?: string[] } = {}) {
  const requests: MethodCall[][] = [];
  const threads: Record<string, string[]> = { t1: ["m1", "m2", "s1"], t2: ["m3"] };
  const threadOf: Record<string, string> = { m1: "t1", m2: "t1", s1: "t1", m3: "t2" };
  const boxes: Record<string, Record<string, boolean>> = {
    m1: { inbox: true }, m2: { inbox: true }, s1: { sent: true }, m3: { inbox: true },
  };
  const refuse = new Set(opts.refuse ?? []);
  const client = {
    async session() {
      if (opts.sessionFails) throw new Error("HTTP 502");
      const core: Record<string, number> = {};
      if (opts.maxSet) core.maxObjectsInSet = opts.maxSet;
      if (opts.maxGet) core.maxObjectsInGet = opts.maxGet;
      return { accountId: "acc", capabilities: { "urn:ietf:params:jmap:core": core }, downloadUrlTemplate: "" };
    },
    async request(_using: string[], calls: MethodCall[]) {
      requests.push(calls);
      const results: Record<string, Record<string, unknown>> = {};
      return calls.map(([method, args, tag]) => {
        let out: Record<string, unknown>;
        if (method === "Email/get" && args.properties && (args.properties as string[]).includes("threadId")) {
          out = { list: (args.ids as string[]).filter((id) => threadOf[id]).map((id) => ({ id, threadId: threadOf[id] })) };
        } else if (method === "Thread/get") {
          const ref = args["#ids"] as { resultOf: string };
          const ids = [...new Set(((results[ref.resultOf].list as { threadId: string }[]) ?? []).map((e) => e.threadId))];
          out = { list: ids.map((id) => ({ id, emailIds: threads[id] })) };
        } else if (method === "Email/get") {
          out = { list: (args.ids as string[]).filter((id) => boxes[id]).map((id) => ({ id, mailboxIds: boxes[id] })) };
        } else if (method === "Email/set" && args.update) {
          const ids = Object.keys(args.update as object);
          out = { notUpdated: Object.fromEntries(ids.filter((id) => refuse.has(id)).map((id) => [id, { type: "notFound" }])) };
        } else if (method === "Email/set" && args.destroy) {
          const ids = args.destroy as string[];
          out = { notDestroyed: Object.fromEntries(ids.filter((id) => refuse.has(id)).map((id) => [id, { type: "notFound" }])) };
        } else {
          throw new Error(`unexpected ${method}`);
        }
        results[tag] = out;
        return out;
      });
    },
  };
  return { svc: new MailService(client as unknown as JmapClient, "acc"), requests };
}

describe("MailService.conversationIds", () => {
  it("resolves several rows in two requests, keeping each conversation inside the folder", async () => {
    const { svc, requests } = fakeServer();
    expect(await svc.conversationIds(["m2", "m3"], "inbox")).toEqual(["m2", "m1", "m3"]);
    expect(requests).toHaveLength(2);
  });

  it("chunks the lookups by maxObjectsInGet, still in two requests", async () => {
    const { svc, requests } = fakeServer({ maxGet: 1 });
    expect((await svc.conversationIds(["m2", "m3"], "inbox")).sort()).toEqual(["m1", "m2", "m3"]);
    expect(requests).toHaveLength(2);
    expect(requests[0].map((c) => c[0])).toEqual(["Email/get", "Thread/get", "Email/get", "Thread/get"]);
    expect(requests[1].every((c) => (c[1].ids as string[]).length === 1)).toBe(true);
  });
});

describe("MailService batch Email/set", () => {
  it("chunks updates by the session's maxObjectsInSet", async () => {
    const { svc, requests } = fakeServer({ maxSet: 2 });
    await svc.moveMany(["a", "b", "c", "d", "e"], "archive");
    const sets = requests.filter((r) => r[0][0] === "Email/set");
    expect(sets.map((r) => Object.keys(r[0][1].update as object))).toEqual([["a", "b"], ["c", "d"], ["e"]]);
  });

  it("falls back to the default chunk size when the session cannot be read", async () => {
    const { svc, requests } = fakeServer({ sessionFails: true });
    const ids = Array.from({ length: DEFAULT_MAX_OBJECTS + 1 }, (_, i) => `x${i}`);
    await svc.deleteMany(ids);
    expect(requests.map((r) => (r[0][1].destroy as string[]).length)).toEqual([DEFAULT_MAX_OBJECTS, 1]);
  });

  it("throws when the server refuses an id, instead of reporting success", async () => {
    const { svc } = fakeServer({ refuse: ["stale"] });
    await expect(svc.moveTo("stale", "inbox")).rejects.toBeInstanceOf(MailActionError);
    await expect(svc.markReadMany(["ok", "stale"], true)).rejects.toMatchObject({ failed: ["stale"], total: 2 });
    await expect(svc.deleteMany(["stale"])).rejects.toBeInstanceOf(MailActionError);
    await expect(svc.setStarredMany(["ok"], true)).resolves.toBeUndefined();
  });
});
