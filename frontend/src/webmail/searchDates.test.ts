import { describe, it, expect } from "vitest";
import { localDayEnd, localDayStart } from "./searchDates";

describe("advanced search date bounds", () => {
  it("starts at local midnight of the chosen day, whatever the time zone", () => {
    const d = new Date(localDayStart("2026-03-05")!);
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2026, 2, 5, 0, 0]);
  });

  it("ends at local midnight of the next day, so the end date is included", () => {
    const d = new Date(localDayEnd("2026-03-05")!);
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()]).toEqual([2026, 2, 6, 0]);
    const lastMinute = new Date(2026, 2, 5, 23, 59).getTime();
    expect(lastMinute).toBeLessThan(d.getTime());
  });

  it("rolls over month and year ends", () => {
    const d = new Date(localDayEnd("2026-12-31")!);
    expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([2027, 0, 1]);
  });

  it("rejects malformed input", () => {
    expect(localDayStart("")).toBeNull();
    expect(localDayEnd("05/03/2026")).toBeNull();
  });
});
