// Presentation messages over the LiveKit data channel ("pres" topic) and the rule for which
// participant may send each one. The sender's identity comes from LiveKit, not from the payload.

export type Stroke = { pts: number[]; color: string; w: number }; // normalized pts (0..1), x,y pairs
export type PresMsg =
  | { t: "hello" }
  | { t: "start"; id: string; token: string; by: string; slide: number; granted: string[] }
  | { t: "slide"; n: number }
  | { t: "stroke"; page: number; s: Stroke }
  /** Snapshot of a page's strokes, for someone joining mid-way. `reset` marks the first batch:
   *  replaces whatever is there; the following ones append (a long drawing doesn't fit in a single packet). */
  | { t: "strokes"; page: number; list: Stroke[]; reset: boolean }
  | { t: "clear"; page: number }
  | { t: "laser"; x: number; y: number }
  | { t: "laserOff" }
  | { t: "grant"; id: string }
  | { t: "revoke"; id: string }
  | { t: "stop" };

/** Cap per packet when resending strokes. LiveKit cuts off near 15 KB; we keep margin. */
export const MAX_SNAPSHOT_BYTES = 8000;

/**
 * acceptPresMsg says whether a message from `from` may change the local presentation state.
 * Anyone may ask for the state; a participant may only announce a presentation as their own;
 * drawing and the laser need the presenter or a pen grant; everything else is the presenter's.
 */
export function acceptPresMsg(m: PresMsg, from: string | undefined, presenter: string | undefined, granted: ReadonlySet<string>): boolean {
  if (!from) return false;
  switch (m.t) {
    case "hello": return true;
    case "start": return m.by === from;
    case "stroke": case "clear": case "laser": case "laserOff":
      return from === presenter || granted.has(from);
    default: return from === presenter;
  }
}

/** strokeBatches splits a page's strokes into packets that fit the data channel. */
export function strokeBatches(list: Stroke[], maxBytes = MAX_SNAPSHOT_BYTES): Stroke[][] {
  const out: Stroke[][] = [];
  let batch: Stroke[] = [];
  let bytes = 0;
  for (const s of list) {
    const size = s.pts.length * 8 + 40;
    if (bytes + size > maxBytes && batch.length) { out.push(batch); batch = []; bytes = 0; }
    batch.push(s); bytes += size;
  }
  if (batch.length) out.push(batch);
  return out;
}
