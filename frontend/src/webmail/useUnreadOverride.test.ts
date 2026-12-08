import { describe, it, expect } from "vitest";
import { unreadCount } from "./useUnreadOverride";
import type { Mailbox } from "../jmap/types";

const box = (unreadEmails: number) => ({ id: "in", name: "Inbox", unreadEmails }) as unknown as Mailbox;

describe("unreadCount", () => {
  it("uses the measured count while the server still reports the count seen when measuring", () => {
    expect(unreadCount(box(1), { real: 0, server: 1 })).toBe(0);
  });
  it("follows the server again once its count changes", () => {
    expect(unreadCount(box(0), { real: 5, server: 5 })).toBe(0);
    expect(unreadCount(box(3), undefined)).toBe(3);
  });
});
