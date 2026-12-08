import { describe, it, expect } from "vitest";
import { dockOffset } from "./useDockOffset";

describe("dockOffset", () => {
  it("places windows side by side while they fit", () => {
    expect(dockOffset(0, 1920)).toBe(24);
    expect(dockOffset(1, 1920)).toBe(24 + 736);
  });
  it("keeps every window inside the viewport", () => {
    for (const vw of [1024, 1280, 1440]) {
      for (const i of [0, 1, 2, 3]) {
        const off = dockOffset(i, vw)!;
        expect(off).toBeGreaterThanOrEqual(0);
        expect(off + Math.min(720, vw * 0.96)).toBeLessThanOrEqual(vw);
      }
    }
  });
  it("leaves phones to the stylesheet", () => {
    expect(dockOffset(2, 375)).toBeUndefined();
  });
});
