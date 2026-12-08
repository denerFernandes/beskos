import { describe, it, expect } from "vitest";
import { MailService } from "./mail";
import { MailActionError } from "./mailBatch";
import type { JmapClient, MethodCall } from "./client";

// A fake JMAP server answering each call through `answer`; every request is recorded.
function fake(answer: (method: string, args: Record<string, unknown>) => Record<string, unknown>) {
  const requests: MethodCall[][] = [];
  const client = {
    async session() { return { accountId: "acc", capabilities: {}, downloadUrlTemplate: "" }; },
    async request(_using: string[], calls: MethodCall[]) {
      requests.push(calls);
      return calls.map(([method, args]) => answer(method, args));
    },
  };
  return { svc: new MailService(client as unknown as JmapClient, "acc"), requests };
}

describe("MailService.allIds", () => {
  it("queries the given filter page by page", async () => {
    const all = Array.from({ length: 700 }, (_, i) => `e${i}`);
    const { svc, requests } = fake((_m, args) => {
      const pos = args.position as number;
      return { ids: all.slice(pos, pos + (args.limit as number)) };
    });
    const filter = { hasKeyword: "$label_1" };
    expect(await svc.allIds(filter)).toEqual(all);
    expect(requests).toHaveLength(2);
    expect(requests[0][0][1].filter).toBe(filter);
    expect(requests[1][0][1].position).toBe(500);
  });
});

describe("MailService.getThread", () => {
  it("leaves drafts and trashed copies out of the conversation", async () => {
    const { svc } = fake((method) => {
      if (method === "Mailbox/get") return { list: [{ id: "in", role: "inbox" }, { id: "tr", role: "trash" }, { id: "dr", role: "drafts" }] };
      if (method === "Thread/get") return { list: [{ id: "t", emailIds: ["m1", "m2", "d1"] }] };
      return {
        list: [
          { id: "m1", receivedAt: "1", mailboxIds: { in: true } },
          { id: "m2", receivedAt: "2", mailboxIds: { tr: true } },
          { id: "d1", receivedAt: "3", mailboxIds: { dr: true }, keywords: { $draft: true } },
        ],
      };
    });
    expect((await svc.getThread("m1")).map((e) => e.id)).toEqual(["m1"]);
  });
});

describe("MailService.setLabelMany", () => {
  it("throws when the server refuses an id", async () => {
    const { svc } = fake((_m, args) => ({ notUpdated: "x2" in (args.update as object) ? { x2: { type: "notFound" } } : {} }));
    await expect(svc.setLabelMany(["x1", "x2"], "$label_1", true)).rejects.toBeInstanceOf(MailActionError);
    await expect(svc.setLabel("x1", "$label_1", true)).resolves.toBeUndefined();
  });
});

describe("MailService.search", () => {
  it("leaves the excluded folders out and applies the list order on the server", async () => {
    const { svc, requests } = fake((method) => (method === "Email/query" ? { ids: ["e1"], total: 1 } : { list: [] }));
    await svc.search("invoice", 0, 50, { sort: { property: "subject", isAscending: true }, exclude: ["tr"] });
    const query = requests[0][0][1];
    expect(query.filter).toEqual({
      operator: "AND", conditions: [{ text: "invoice" }, { operator: "NOT", conditions: [{ inMailbox: "tr" }] }],
    });
    expect(query.sort).toEqual([{ property: "subject", isAscending: true }, { property: "receivedAt", isAscending: false }]);
  });
});
