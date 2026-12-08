import type { MouseEvent } from "react";

// Click handler for a rendered wiki body (.wiki-body): a page link opens the linked page through
// onOpenPage; an absolute link to another site opens in a new tab. Other clicks are left alone.
export function wikiBodyClick(e: MouseEvent<HTMLElement>, onOpenPage: (pageId: string) => void): void {
  const el = e.target as HTMLElement;
  const link = el.closest<HTMLElement>(".wiki-pagelink");
  if (link?.dataset.pageId) { e.preventDefault(); onOpenPage(link.dataset.pageId); return; }
  const a = el.closest<HTMLAnchorElement>("a[href]");
  if (a && /^https?:/i.test(a.getAttribute("href") ?? "") && a.origin !== window.location.origin) {
    e.preventDefault();
    window.open(a.href, "_blank", "noopener,noreferrer");
  }
}
