import type { CSSProperties } from "react";

// Layout helpers for the calendar grids: side-by-side columns for overlapping timed blocks, the
// time-zone label of the grid corner, and the event colour variables.

export interface Placed<T> { item: T; col: number; cols: number }

// layoutColumns places overlapping intervals side by side: each item gets a column, and every item
// of a group of mutually overlapping items shares the group's column count. `end` should already
// include the block's minimum visual height, so blocks that only touch on screen do not overlap.
export function layoutColumns<T>(items: T[], start: (t: T) => number, end: (t: T) => number): Placed<T>[] {
  const sorted = [...items].sort((a, b) => start(a) - start(b) || end(b) - end(a));
  const out: Placed<T>[] = [];
  let group: Placed<T>[] = [];
  let colEnds: number[] = [];
  let groupEnd = -Infinity;
  const close = () => { for (const p of group) p.cols = colEnds.length; group = []; colEnds = []; };
  for (const it of sorted) {
    const s = start(it), e = end(it);
    if (s >= groupEnd) close();
    let col = colEnds.findIndex((free) => free <= s);
    if (col < 0) { col = colEnds.length; colEnds.push(e); } else colEnds[col] = e;
    const p = { item: it, col, cols: 1 };
    group.push(p);
    out.push(p);
    groupEnd = Math.max(groupEnd, e);
  }
  close();
  return out;
}

// gmtLabel formats a UTC offset in minutes east of UTC: "GMT-3", "GMT+5:30", "GMT+0".
export function gmtLabel(offsetMin: number): string {
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const h = Math.floor(abs / 60), m = abs % 60;
  return `GMT${sign}${h}${m ? ":" + String(m).padStart(2, "0") : ""}`;
}

// evStyle sets the card colour variables. Text on a solid colour is white only when the event has
// a colour of its own; without one the CSS falls back to the theme's accent pair.
export function evStyle(color: string | undefined): CSSProperties {
  return (color ? { "--evc": color, "--evc-on": "#fff" } : {}) as CSSProperties;
}
