import { describe, it, expect } from "vitest";
import { jmapSort, sortSummaries, withoutMailboxes } from "./mailSort";
import type { EmailSummary } from "./types";

const msg = (id: string, from: string, subject: string, receivedAt: string) =>
  ({ id, from: [{ email: `${from}@x.org`, name: from }], subject, receivedAt, preview: "" }) as unknown as EmailSummary;

describe("jmapSort", () => {
  it("sorts by date alone, and by sender or subject with the newest first among ties", () => {
    expect(jmapSort({ property: "receivedAt", isAscending: false })).toEqual([{ property: "receivedAt", isAscending: false }]);
    expect(jmapSort({ property: "from", isAscending: true })).toEqual([
      { property: "from", isAscending: true }, { property: "receivedAt", isAscending: false },
    ]);
  });
});

describe("sortSummaries", () => {
  it("orders the whole set like the server does", () => {
    const list = [msg("a", "bob", "Zeta", "2"), msg("b", "Ana", "alpha", "1"), msg("c", "ana", "beta", "3")];
    expect(sortSummaries(list, { property: "from", isAscending: true }).map((m) => m.id)).toEqual(["c", "b", "a"]);
    expect(sortSummaries(list, { property: "subject", isAscending: true }).map((m) => m.id)).toEqual(["b", "c", "a"]);
    expect(sortSummaries(list, { property: "receivedAt", isAscending: false }).map((m) => m.id)).toEqual(["c", "a", "b"]);
  });
});

describe("withoutMailboxes", () => {
  it("leaves the given folders out of a filter", () => {
    expect(withoutMailboxes({ text: "x" }, [])).toEqual({ text: "x" });
    expect(withoutMailboxes({ text: "x" }, ["tr", "sp"])).toEqual({
      operator: "AND",
      conditions: [{ text: "x" }, { operator: "NOT", conditions: [{ inMailbox: "tr" }, { inMailbox: "sp" }] }],
    });
    expect(withoutMailboxes(null, ["tr"])).toEqual({ operator: "NOT", conditions: [{ inMailbox: "tr" }] });
  });
});
