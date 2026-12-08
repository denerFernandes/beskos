// Date bounds for the advanced search, in the person's local time zone. A date input yields
// "YYYY-MM-DD"; `new Date("YYYY-MM-DD")` would read it as UTC midnight, shifting the day for anyone
// outside UTC. JMAP's `after` is inclusive and `before` exclusive, so the end of the range is the
// start of the following day: the end date itself is included.

function parseYMD(ymd: string): [number, number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  return m ? [Number(m[1]), Number(m[2]) - 1, Number(m[3])] : null;
}

// localDayStart is local midnight at the start of `ymd`, as an ISO instant, or null if invalid.
export function localDayStart(ymd: string): string | null {
  const p = parseYMD(ymd);
  return p ? new Date(p[0], p[1], p[2]).toISOString() : null;
}

// localDayEnd is local midnight at the start of the day AFTER `ymd` (the exclusive bound that
// keeps the whole of `ymd`), as an ISO instant, or null if invalid.
export function localDayEnd(ymd: string): string | null {
  const p = parseYMD(ymd);
  return p ? new Date(p[0], p[1], p[2] + 1).toISOString() : null;
}
