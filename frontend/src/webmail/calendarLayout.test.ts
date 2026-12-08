import { describe, expect, it } from "vitest";
import { evStyle, gmtLabel, layoutColumns } from "./calendarLayout";

type I = { id: string; s: number; e: number };
const place = (items: I[]) => {
  const out = layoutColumns(items, (i) => i.s, (i) => i.e);
  return Object.fromEntries(out.map((p) => [p.item.id, [p.col, p.cols]]));
};

describe("layoutColumns", () => {
  it("puts two events at the same hour side by side", () => {
    expect(place([{ id: "a", s: 10, e: 11 }, { id: "b", s: 10, e: 11 }])).toEqual({ a: [0, 2], b: [1, 2] });
  });
  it("keeps separate groups full width", () => {
    expect(place([{ id: "a", s: 9, e: 10 }, { id: "b", s: 10, e: 11 }])).toEqual({ a: [0, 1], b: [0, 1] });
  });
  it("reuses a freed column inside a group", () => {
    const got = place([{ id: "long", s: 9, e: 12 }, { id: "x", s: 9, e: 10 }, { id: "y", s: 10, e: 11 }]);
    expect(got).toEqual({ long: [0, 2], x: [1, 2], y: [1, 2] });
  });
});

describe("gmtLabel", () => {
  it("prints whole and fractional offsets", () => {
    expect(gmtLabel(-180)).toBe("GMT-3");
    expect(gmtLabel(330)).toBe("GMT+5:30");
    expect(gmtLabel(0)).toBe("GMT+0");
    expect(gmtLabel(-570)).toBe("GMT-9:30");
  });
});

describe("evStyle", () => {
  it("sets white text only with an event colour", () => {
    expect(evStyle("#336699")).toEqual({ "--evc": "#336699", "--evc-on": "#fff" });
    expect(evStyle("")).toEqual({});
  });
});
