// Leave guard: the view that holds unsaved work registers a check that runs before the shell
// switches to another view. The check returns true when it kept the person in place (and asked
// them what to do, receiving `go` to continue once they discard); false lets the navigation run.
type Guard = (go: () => void) => boolean;

let guard: Guard | null = null;

export function setLeaveGuard(g: Guard | null): void {
  guard = g;
}

// guardedLeave runs `go` unless the registered guard holds the navigation back.
export function guardedLeave(go: () => void): void {
  if (guard && guard(go)) return;
  go();
}
