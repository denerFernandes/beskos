import { describe, it, expect } from "vitest";
import { installPopGuard } from "./wikiNavGuard";

// A minimal window: one popstate listener and a history whose go() is recorded.
function fakeWindow(idx: number) {
  let listener: ((ev: Event) => void) | null = null;
  const moves: number[] = [];
  const win = {
    addEventListener: (_t: string, fn: (ev: Event) => void) => { listener = fn; },
    removeEventListener: () => { listener = null; },
    history: { state: { idx }, go: (d: number) => { moves.push(d); } },
  };
  const pop = (toIdx: number) => {
    let stopped = false;
    const ev = { state: { idx: toIdx }, stopImmediatePropagation: () => { stopped = true; } } as unknown as Event;
    listener?.(ev);
    return stopped;
  };
  return { win: win as unknown as Parameters<typeof installPopGuard>[0], moves, pop, attached: () => listener !== null };
}

describe("installPopGuard", () => {
  it("lets back/forward through when nothing is unsaved", () => {
    const f = fakeWindow(5);
    installPopGuard(f.win, () => false, () => { throw new Error("should not block"); });
    expect(f.pop(4)).toBe(false);
    expect(f.moves).toEqual([]);
  });

  it("blocks a back move with unsaved edits, reverts it, and repeats it on proceed", () => {
    const f = fakeWindow(5);
    let proceed: (() => void) | null = null;
    installPopGuard(f.win, () => true, (p) => { proceed = p; });
    expect(f.pop(4)).toBe(true);        // the router never sees the back move
    expect(f.moves).toEqual([1]);       // the browser returns to the edited entry
    expect(f.pop(5)).toBe(true);        // the revert itself is hidden from the router as well
    expect(proceed).not.toBeNull();
    proceed!();
    expect(f.moves).toEqual([1, -1]);   // the original move is repeated
    expect(f.pop(4)).toBe(false);       // and this time reaches the router
  });

  it("removes its listener", () => {
    const f = fakeWindow(2);
    const off = installPopGuard(f.win, () => true, () => {});
    off();
    expect(f.attached()).toBe(false);
  });
});
