import { describe, expect, it } from "vitest";
import { chatDayLabel, chatTimeLabel, startsNewDay } from "./chatTime";
import { pickDefaultChannel } from "./useActiveChannel";
import type { ChatChannel } from "./backend";

const local = (y: number, mo: number, d: number, h = 12, mi = 0) => new Date(y, mo, d, h, mi).toISOString();
const labels = { today: "Today", yesterday: "Yesterday" };

describe("day grouping", () => {
  it("starts a new day across local midnight", () => {
    expect(startsNewDay(local(2026, 0, 6, 0, 1), local(2026, 0, 5, 23, 59))).toBe(true);
    expect(startsNewDay(local(2026, 0, 5, 23, 59), local(2026, 0, 5, 0, 1))).toBe(false);
    expect(startsNewDay(local(2026, 0, 5))).toBe(true);
  });
  it("labels today, yesterday and older days", () => {
    const now = new Date(2026, 5, 10, 9, 0);
    expect(chatDayLabel(local(2026, 5, 10, 1), "en", labels, now)).toBe("Today");
    expect(chatDayLabel(local(2026, 5, 9, 23), "en", labels, now)).toBe("Yesterday");
    expect(chatDayLabel(local(2026, 5, 1), "en", labels, now)).toBe("Monday, June 1");
    expect(chatDayLabel(local(2025, 5, 1), "en", labels, now)).toContain("2025");
  });
  it("always shows the time", () => {
    expect(chatTimeLabel(local(2020, 0, 1, 14, 5), "en-GB")).toBe("14:05");
  });
});

describe("pickDefaultChannel", () => {
  const ch = (id: string, o: Partial<ChatChannel> = {}): ChatChannel => ({ id, kind: "public", name: id, topic: "", ...o });
  const list = [ch("dm1", { kind: "dm" }), ch("x"), ch("gen", { is_general: true })];
  it("prefers the last opened conversation", () => expect(pickDefaultChannel(list, "dm1")).toBe("dm1"));
  it("falls back to General, never to an arbitrary DM", () => expect(pickDefaultChannel(list, "gone")).toBe("gen"));
  it("is null with only direct messages", () => expect(pickDefaultChannel([ch("dm1", { kind: "dm" })], null)).toBeNull());
});
