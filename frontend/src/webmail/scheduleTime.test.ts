import { describe, expect, it } from "vitest";
import { parseFutureDateTime, toLocalInputValue } from "./scheduleTime";

describe("scheduleTime", () => {
  const now = new Date(2026, 0, 1, 10, 0);
  it("accepts a later local time", () => {
    expect(parseFutureDateTime("2026-01-01T10:01", now)?.getTime()).toBe(new Date(2026, 0, 1, 10, 1).getTime());
  });
  it("rejects past, equal, empty and malformed values", () => {
    expect(parseFutureDateTime("2026-01-01T10:00", now)).toBeNull();
    expect(parseFutureDateTime("2025-12-31T23:59", now)).toBeNull();
    expect(parseFutureDateTime("", now)).toBeNull();
    expect(parseFutureDateTime("2026-13-45T99:99", now)).toBeNull();
  });
  it("formats a date for datetime-local", () => {
    expect(toLocalInputValue(new Date(2026, 2, 5, 7, 4))).toBe("2026-03-05T07:04");
  });
});
