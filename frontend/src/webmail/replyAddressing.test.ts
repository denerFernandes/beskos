import { describe, it, expect } from "vitest";
import { ownAddresses, findOwn, replyFrom, replyRecipients, canReplyAll, addressNames } from "./replyAddressing";

// A reply that goes out from the wrong address, or back to the person who wrote it, is the kind
// of mistake a customer notices in front of their own customer. These cases pin both directions.

const mine = ownAddresses("ana@acme.com", ["sales@acme.com", "Billing@Acme.com"]);
const a = (email: string, name?: string) => ({ email, name });
const emails = (list: { email: string }[]) => list.map((x) => x.email);

describe("ownAddresses", () => {
  it("puts the primary first and drops duplicates and blanks, case-insensitively", () => {
    expect(ownAddresses("Ana@acme.com", ["ana@ACME.com", "", " sales@acme.com "])).toEqual(["Ana@acme.com", "sales@acme.com"]);
  });

  it("returns the configured spelling of an address", () => {
    expect(findOwn("BILLING@acme.com", mine)).toBe("Billing@Acme.com");
    expect(findOwn("other@acme.com", mine)).toBeUndefined();
    expect(findOwn("", mine)).toBeUndefined();
  });
});

describe("replyFrom", () => {
  it("uses the alias the message was sent to", () => {
    expect(replyFrom({ from: [a("bob@x.com")], to: [a("SALES@acme.com")] }, mine, "ana@acme.com")).toBe("sales@acme.com");
  });

  it("looks in To before Cc", () => {
    const m = { from: [a("bob@x.com")], to: [a("bob2@x.com"), a("billing@acme.com")], cc: [a("sales@acme.com")] };
    expect(replyFrom(m, mine, "ana@acme.com")).toBe("Billing@Acme.com");
  });

  it("falls back to Cc, then to the primary", () => {
    expect(replyFrom({ from: [a("bob@x.com")], to: [a("list@x.com")], cc: [a("sales@acme.com")] }, mine, "ana@acme.com")).toBe("sales@acme.com");
    expect(replyFrom({ from: [a("bob@x.com")], to: [a("list@x.com")] }, mine, "ana@acme.com")).toBe("ana@acme.com");
  });

  it("keeps the address of a message the person sent", () => {
    expect(replyFrom({ from: [a("sales@acme.com")], to: [a("bob@x.com")] }, mine, "ana@acme.com")).toBe("sales@acme.com");
  });
});

describe("replyRecipients for a received message", () => {
  const m = {
    from: [a("bob@x.com", "Bob")],
    to: [a("sales@acme.com"), a("carol@x.com")],
    cc: [a("ana@acme.com"), a("dave@x.com"), a("BOB@x.com")],
  };

  it("replies to the sender", () => {
    expect(replyRecipients(m, mine, false)).toEqual({ to: [a("bob@x.com", "Bob")], cc: [] });
  });

  it("prefers Reply-To over From", () => {
    expect(emails(replyRecipients({ ...m, replyTo: [a("list@x.com")] }, mine, false).to)).toEqual(["list@x.com"]);
  });

  it("reply-all copies everyone except the person's own addresses and the reply target", () => {
    const r = replyRecipients(m, mine, true);
    expect(emails(r.to)).toEqual(["bob@x.com"]);
    expect(emails(r.cc)).toEqual(["carol@x.com", "dave@x.com"]);
  });

  it("reply-all with Reply-To still copies the other recipients, not the person", () => {
    const r = replyRecipients({ ...m, replyTo: [a("list@x.com")] }, mine, true);
    expect(emails(r.cc)).toEqual(["carol@x.com", "dave@x.com", "BOB@x.com"]);
  });
});

describe("replyRecipients for a message the person sent", () => {
  const sent = {
    from: [a("sales@acme.com")],
    to: [a("bob@x.com"), a("ana@acme.com")],
    cc: [a("carol@x.com"), a("billing@acme.com")],
  };

  it("replies to the original recipients, never to the person", () => {
    expect(emails(replyRecipients(sent, mine, false).to)).toEqual(["bob@x.com"]);
  });

  it("reply-all adds the original Cc without the person's addresses", () => {
    const r = replyRecipients(sent, mine, true);
    expect(emails(r.to)).toEqual(["bob@x.com"]);
    expect(emails(r.cc)).toEqual(["carol@x.com"]);
  });

  it("a note to self keeps replying to self", () => {
    expect(emails(replyRecipients({ from: [a("ana@acme.com")], to: [a("ana@acme.com")] }, mine, false).to)).toEqual(["ana@acme.com"]);
  });
});

describe("canReplyAll", () => {
  it("is false when the only other recipient is one of the person's aliases", () => {
    expect(canReplyAll({ from: [a("bob@x.com")], to: [a("ana@acme.com")], cc: [a("sales@acme.com")] }, mine)).toBe(false);
  });

  it("is true when someone else was copied", () => {
    expect(canReplyAll({ from: [a("bob@x.com")], to: [a("ana@acme.com"), a("carol@x.com")] }, mine)).toBe(true);
  });

  it("for a sent message, is true only with a Cc outside the person's addresses", () => {
    expect(canReplyAll({ from: [a("ana@acme.com")], to: [a("bob@x.com"), a("carol@x.com")] }, mine)).toBe(false);
    expect(canReplyAll({ from: [a("ana@acme.com")], to: [a("bob@x.com")], cc: [a("carol@x.com")] }, mine)).toBe(true);
  });
});

describe("addressNames", () => {
  it("maps lowercase addresses to the first non-empty name", () => {
    expect(addressNames([a("Bob@x.com", "Bob")], [a("bob@x.com", "Robert"), a("c@x.com", " "), a("d@x.com")])).toEqual({ "bob@x.com": "Bob" });
  });
});
