import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

// Distance from the bottom (px) that still counts as "reading the latest messages".
export const NEAR_BOTTOM_PX = 80;

interface Options {
  scroller: RefObject<HTMLDivElement | null>;
  ids: string[]; // rendered message ids, chronological
  lastMine: boolean; // the newest message was written by the reader
  resetKey: string; // the conversation: positioning restarts when it changes
  hold: boolean; // a jump to a message is pending; it positions the list itself
  liveTail: boolean; // the list ends at the live tail (not a detached window)
  initialTarget?: () => Element | null; // where to open (e.g. the unread divider); default bottom
}

// Scroll behaviour of a chat list:
// - opens at `initialTarget` (or the bottom);
// - a new message scrolls down only when the reader was near the bottom or wrote it; otherwise it
//   is counted in `newCount` for a "new messages" pill;
// - prepending older messages keeps the visible position;
// - content that grows later (images, link previews) keeps a reader at the bottom at the bottom.
export function useChatScroll({ scroller, ids, lastMine, resetKey, hold, liveTail, initialTarget }: Options) {
  const atBottomRef = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const [newCount, setNewCount] = useState(0);
  const positioned = useRef(false);
  const holdRef = useRef(hold);
  holdRef.current = hold;
  const prev = useRef<{ first?: string; last?: string; ids: string[]; height: number }>({ ids: [], height: 0 });
  const wantBottom = useRef(false);

  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX;
    atBottomRef.current = near;
    setAtBottom(near);
    if (near) setNewCount(0);
  }, [scroller]);

  const toBottom = useCallback(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [scroller]);

  // Public: jump to the newest message (also after the list is replaced, e.g. "jump to latest").
  const scrollToBottom = useCallback(() => {
    wantBottom.current = true;
    atBottomRef.current = true;
    toBottom();
    setNewCount(0);
  }, [toBottom]);

  const keyRef = useRef<string | null>(null);
  const first = ids[0];
  const last = ids[ids.length - 1];
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (keyRef.current !== resetKey) { // another conversation: start over
      keyRef.current = resetKey;
      positioned.current = false;
      wantBottom.current = false;
      prev.current = { ids: [], height: 0 };
      atBottomRef.current = true;
      setNewCount(0);
    }
    const p = prev.current;
    if (!positioned.current) {
      if (ids.length > 0) {
        positioned.current = true;
        if (!holdRef.current) {
          const target = initialTarget?.();
          if (target) target.scrollIntoView({ block: "start" });
          else toBottom();
        }
        measure();
      }
    } else if (wantBottom.current) {
      wantBottom.current = false;
      toBottom();
    } else if (first !== p.first && last === p.last && p.first !== undefined) {
      el.scrollTop += el.scrollHeight - p.height; // older messages were prepended
    } else if (last !== p.last && p.last !== undefined && !holdRef.current) {
      const at = ids.indexOf(p.last);
      if (at >= 0) { // a real append (not a replaced window)
        if (liveTail && (atBottomRef.current || lastMine)) { atBottomRef.current = true; toBottom(); }
        else setNewCount((n) => n + ids.length - at - 1);
      }
    }
    prev.current = { first, last, ids, height: el.scrollHeight };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first, last, ids.length, resetKey]);

  // Late growth (images, previews, a taller composer): stay pinned to the bottom when there.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const stick = () => {
      if (positioned.current && atBottomRef.current && !holdRef.current) toBottom();
      prev.current = { ...prev.current, height: el.scrollHeight };
    };
    const mo = new MutationObserver(stick);
    mo.observe(el, { childList: true, subtree: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(stick) : null;
    ro?.observe(el);
    el.addEventListener("load", stick, true); // <img> load does not bubble; capture catches it
    return () => { mo.disconnect(); ro?.disconnect(); el.removeEventListener("load", stick, true); };
  }, [scroller, toBottom, resetKey]);

  return { atBottom, newCount, scrollToBottom, onScroll: measure };
}
