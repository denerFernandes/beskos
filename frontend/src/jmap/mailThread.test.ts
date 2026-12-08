import { describe, it, expect } from "vitest";
import { visibleThread, replyTarget } from "./mailThread";
import type { EmailFull } from "./types";

function msg(id: string, at: string, extra: Partial<EmailFull> = {}): EmailFull {
  return {
    id, receivedAt: at, from: null, to: null, subject: "", preview: "", hasAttachment: false,
    mailboxIds: { inbox: true }, textBody: [], htmlBody: [], bodyValues: {}, attachments: [], ...extra,
  };
}

describe("visibleThread", () => {
  const excluded = ["trash", "junk"];

  it("orders chronologically and drops drafts other than the opened one", () => {
    const list = [
      msg("d1", "2026-01-03", { keywords: { $draft: true }, mailboxIds: { drafts: true } }),
      msg("m2", "2026-01-02"),
      msg("m1", "2026-01-01"),
    ];
    expect(visibleThread(list, "m1", excluded).map((e) => e.id)).toEqual(["m1", "m2"]);
    expect(visibleThread(list, "d1", excluded).map((e) => e.id)).toEqual(["m1", "m2", "d1"]);
  });

  it("drops messages only in Trash or Spam unless the opened message is there", () => {
    const list = [
      msg("m1", "2026-01-01"),
      msg("t1", "2026-01-02", { mailboxIds: { trash: true } }),
      msg("x1", "2026-01-03", { mailboxIds: { trash: true, inbox: true } }),
    ];
    expect(visibleThread(list, "m1", excluded).map((e) => e.id)).toEqual(["m1", "x1"]);
    expect(visibleThread(list, "t1", excluded).map((e) => e.id)).toEqual(["m1", "t1", "x1"]);
  });

  it("shows the same message in two folders once, never merging messages without a Message-ID", () => {
    const list = [
      msg("sent", "2026-01-01", { messageId: ["a@x"], mailboxIds: { sent: true } }),
      msg("in", "2026-01-01", { messageId: ["a@x"] }),
      msg("n1", "2026-01-02"),
      msg("n2", "2026-01-02"),
    ];
    expect(visibleThread(list, "in", excluded).map((e) => e.id)).toEqual(["sent", "n1", "n2"]);
  });
});

describe("replyTarget", () => {
  it("picks the newest message that is not a draft", () => {
    const msgs = [msg("m1", "1"), msg("m2", "2"), msg("d", "3", { keywords: { $draft: true } })];
    expect(replyTarget(msgs)?.id).toBe("m2");
  });
  it("falls back to the newest message when all are drafts, and to undefined when empty", () => {
    expect(replyTarget([msg("d", "1", { keywords: { $draft: true } })])?.id).toBe("d");
    expect(replyTarget([])).toBeUndefined();
  });
});
