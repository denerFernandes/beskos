import { useEffect, useState } from "react";

const GAP = 16;
const EDGE = 24;
const MAX_WIDTH = 720;
const MOBILE = 720;

// dockOffset returns the inline-end offset of composer window `index` (0 = rightmost) so that it
// stays fully on screen: windows sit side by side while they fit, and the ones that do not are
// pulled back inside the viewport, overlapping the others. Undefined on narrow screens, where
// the stylesheet spans the window across the screen.
export function dockOffset(index: number, viewportWidth: number): number | undefined {
  if (viewportWidth <= MOBILE) return undefined;
  const width = Math.min(MAX_WIDTH, viewportWidth * 0.96);
  const wanted = EDGE + index * (width + GAP);
  const furthest = Math.max(0, viewportWidth - width - 8);
  return Math.min(wanted, furthest);
}

// useDockOffset recomputes the offset when the window is resized.
export function useDockOffset(index: number): number | undefined {
  const [vw, setVw] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setVw(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return dockOffset(index, vw);
}
