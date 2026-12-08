import { useEffect, useRef } from "react";

// Browser back/forward cannot be cancelled, and the app's BrowserRouter offers no navigation
// blocker (useBlocker needs a data router). While active, the guard listens to popstate in the
// capture phase, which runs before the router's own listener on window: when `isDirty()` holds, it
// stops the event so the router keeps the current location, moves the browser back to the entry it
// left, and hands the caller a `proceed` function that repeats the original move.
//
// The router stores the position of each history entry in `history.state.idx`; without it (an entry
// the router did not create) the move cannot be reverted and is let through.
function entryIndex(state: unknown): number | null {
  if (state && typeof state === "object" && "idx" in state) {
    const idx = (state as { idx: unknown }).idx;
    return typeof idx === "number" ? idx : null;
  }
  return null;
}

type GuardWindow = Pick<Window, "addEventListener" | "removeEventListener"> & {
  history: Pick<History, "state" | "go">;
};

// installPopGuard attaches the guard to `win` and returns the function that removes it.
export function installPopGuard(win: GuardWindow, isDirty: () => boolean, onBlocked: (proceed: () => void) => void): () => void {
  const here = entryIndex(win.history.state);
  let reverting = false;
  let allowNext = false;
  const onPop = (ev: Event) => {
    if (reverting) { reverting = false; ev.stopImmediatePropagation(); return; }
    if (allowNext) { allowNext = false; return; }
    if (!isDirty()) return;
    const to = entryIndex((ev as PopStateEvent).state);
    if (here === null || to === null || to === here) return;
    const delta = here - to;
    ev.stopImmediatePropagation();
    reverting = true;
    win.history.go(delta);
    onBlocked(() => { allowNext = true; win.history.go(-delta); });
  };
  win.addEventListener("popstate", onPop, true);
  return () => win.removeEventListener("popstate", onPop, true);
}

export function usePopNavigationGuard(active: boolean, isDirty: () => boolean, onBlocked: (proceed: () => void) => void) {
  const latest = useRef({ isDirty, onBlocked });
  latest.current = { isDirty, onBlocked };
  useEffect(() => {
    if (!active) return;
    return installPopGuard(window, () => latest.current.isDirty(), (proceed) => latest.current.onBlocked(proceed));
  }, [active]);
}
