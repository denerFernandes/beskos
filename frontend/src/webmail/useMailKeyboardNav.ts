// Gmail-style keyboard navigation for the mail list, extracted from MailView.tsx (law 1.4).
// j/k move the focus, o/Enter/r open the focused conversation, e archives, # deletes, x (un)selects.
// This is the only handler for these keys: with a conversation open, e and # act on the open
// conversation; otherwise on the focused row. Ignored while typing in a field or editor, with a
// dialog, drawer or viewer open, or with a composer open.
import { useEffect } from "react";
import type { EmailSummary } from "../jmap/types";

interface UseMailKeyboardNavArgs {
  emails: EmailSummary[];
  focusIdx: number;
  setFocusIdx: (updater: (i: number) => number) => void;
  composersCount: number;
  canArchive: boolean;
  canDelete: boolean;
  selected: string | null;
  openRow: (id: string, unread: boolean) => void;
  onArchive: (id: string) => void;
  onDelete: (id: string) => void;
  toggleOne: (id: string) => void;
}

// Overlays that own the keyboard while open: dialogs (.tk-bg), drawers, the advanced search panel
// and the attachment viewer.
const OVERLAY = ".tk-bg.open, .drawer-bg.open, .adv-panel, .viewer-full, [aria-modal='true']";

// isTypingTarget: the key goes to a field or rich-text editor, not to the list.
export function isTypingTarget(el: Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
}

export function useMailKeyboardNav(args: UseMailKeyboardNavArgs): void {
  const {
    emails, focusIdx, setFocusIdx, composersCount, canArchive, canDelete,
    selected, openRow, onArchive, onDelete, toggleOne,
  } = args;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as Element | null;
      if (isTypingTarget(el) || isTypingTarget(document.activeElement)) return;
      if (e.metaKey || e.ctrlKey || e.altKey || composersCount) return;
      if (document.querySelector(OVERLAY)) return;
      const focused = focusIdx >= 0 && focusIdx < emails.length ? emails[focusIdx] : null;
      // Destructive keys act on what the person is looking at: the open conversation first.
      const target = selected ?? focused?.id ?? null;
      switch (e.key) {
        case "j": case "ArrowDown":
          if (!emails.length) return;
          e.preventDefault(); setFocusIdx((i) => Math.min(emails.length - 1, i + 1)); break;
        case "k": case "ArrowUp":
          if (!emails.length) return;
          e.preventDefault(); setFocusIdx((i) => Math.max(0, (i < 0 ? 0 : i) - 1)); break;
        case "o": case "Enter": case "r":
          // Enter on a focused button or link belongs to that control.
          if (e.key === "Enter" && el instanceof HTMLElement && (el.tagName === "BUTTON" || el.tagName === "A")) return;
          if (focused) { e.preventDefault(); openRow(focused.id, !focused.keywords?.$seen || !!focused.threadUnread); }
          break;
        case "e": case "E": if (target && canArchive) { e.preventDefault(); onArchive(target); } break;
        case "#": if (target && canDelete) { e.preventDefault(); onDelete(target); } break;
        case "x": if (focused) { e.preventDefault(); toggleOne(focused.id); } break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [emails, focusIdx, setFocusIdx, composersCount, canArchive, canDelete, selected, openRow, onArchive, onDelete, toggleOne]);
}
