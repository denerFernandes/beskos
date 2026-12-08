import { describe, it, expect } from "vitest";
import { idealListWidth } from "./useResizableListWidth";

describe("idealListWidth", () => {
  it("is about a third of the window, between 420 and 600px", () => {
    expect(idealListWidth(1100)).toBe(420);
    expect(idealListWidth(1500)).toBe(540);
    expect(idealListWidth(2560)).toBe(600);
  });
});
