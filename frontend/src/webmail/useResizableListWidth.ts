// Resizable width of the mail list column, extracted from MailView.tsx (law 1.4 -- 600 lines).
// Persisted per device (localStorage) -- it depends on the screen, not the account.
import { useState } from "react";

const LIST_W_KEY = "mailin.wm.listWidth";
const LIST_W_MIN = 340, LIST_W_MAX = 680;

// idealListWidth is the width before the person resizes the column: about a third of the window,
// between 420 and 600px, so sender, subject and preview stay readable on wide screens.
export function idealListWidth(windowWidth: number): number {
  return Math.round(Math.min(600, Math.max(420, windowWidth * 0.36)));
}

export function useResizableListWidth() {
  const [listW, setListW] = useState<number>(() => {
    const v = Number(localStorage.getItem(LIST_W_KEY));
    return v >= LIST_W_MIN && v <= LIST_W_MAX ? v : idealListWidth(window.innerWidth);
  });
  const [resizing, setResizing] = useState(false);
  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX, startW = listW;
    setResizing(true);
    const move = (ev: PointerEvent) => {
      setListW(Math.min(LIST_W_MAX, Math.max(LIST_W_MIN, startW + (ev.clientX - startX))));
    };
    const up = (ev: PointerEvent) => {
      const w = Math.min(LIST_W_MAX, Math.max(LIST_W_MIN, startW + (ev.clientX - startX)));
      localStorage.setItem(LIST_W_KEY, String(w));
      setResizing(false);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return { listW, resizing, startResize };
}
