// Pure HTML helpers for the composer: escaping, link addresses, and the transform from what the
// editor shows to what is sent. No DOM, so they are unit tested in node.

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

// textToHtml turns plain text into editor HTML (escaped, line breaks kept).
export const textToHtml = (s: string) => escapeHtml(s).replace(/\r?\n/g, "<br>");

// safeLinkUrl returns an address a link may point at: http(s) and mailto are kept, a bare host
// gets https://, and any other scheme (javascript:, data:, ...) is refused with null.
export function safeLinkUrl(raw: string): string | null {
  const url = raw.trim();
  if (!url) return null;
  if (/^(https?:\/\/|mailto:)/i.test(url)) return url;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^[^:]+:\d/.test(url)) return null;
  if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(url)) return `mailto:${url}`;
  return `https://${url}`;
}

// newCid returns a Content-ID for an inline image inserted in the composer.
export function newCid(): string {
  const rnd = Math.random().toString(36).slice(2, 12);
  return `img-${Date.now().toString(36)}-${rnd}@beskos`;
}

const IMG_TAG = /<img\b[^>]*>/gi;
const attr = (tag: string, name: string): string | undefined =>
  tag.match(new RegExp(`\\s${name}="([^"]*)"`, "i"))?.[1];
const dropAttr = (tag: string, name: string) => tag.replace(new RegExp(`\\s${name}="[^"]*"`, "i"), "");

// toSendHtml converts the editor's HTML into the HTML that goes out:
//  - an image shown from a local object URL with data-cid="X" goes back to src="cid:X", so it
//    travels as an inline part of the message;
//  - an external image the reader blocked (data-blocked-src) gets its src back, since quoting or
//    forwarding the message is a deliberate choice to send it on.
export function toSendHtml(html: string): string {
  return html.replace(IMG_TAG, (tag) => {
    let out = tag;
    const cid = attr(out, "data-cid");
    if (cid) {
      out = dropAttr(dropAttr(out, "data-cid"), "src");
      out = out.replace(/^<img\b/i, `<img src="cid:${cid}"`);
    }
    const blocked = attr(out, "data-blocked-src");
    if (blocked && !attr(out, "src")) {
      out = dropAttr(out, "data-blocked-src").replace(/^<img\b/i, `<img src="${blocked}"`);
    }
    return out;
  });
}

// cidValue reads the Content-ID out of a "cid:" URL (RFC 2392 allows %-encoding).
export function cidValue(src: string): string {
  const raw = src.replace(/^cid:/i, "");
  try { return decodeURIComponent(raw); } catch { return raw; }
}

// referencedCids lists the Content-IDs the HTML points at (src="cid:...").
export function referencedCids(html: string): Set<string> {
  const out = new Set<string>();
  for (const tag of html.match(IMG_TAG) ?? []) {
    const src = attr(tag, "src");
    if (src && /^cid:/i.test(src)) out.add(cidValue(src));
  }
  return out;
}

// dataUrlToBlob decodes a data: URL (base64 or percent-encoded) into a Blob, or null when it is
// not one. Decoded by hand so it does not depend on fetch() being allowed to read data: URLs.
export function dataUrlToBlob(url: string): Blob | null {
  const m = url.match(/^data:([^;,]*)((?:;[^;,]*)*?),(.*)$/s);
  if (!m) return null;
  const type = m[1] || "application/octet-stream";
  try {
    if (/;base64$/i.test(m[2])) {
      const bin = atob(m[3].replace(/\s+/g, ""));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type });
    }
    return new Blob([decodeURIComponent(m[3])], { type });
  } catch {
    return null;
  }
}

export interface BigLink { name: string; size: number; url: string }

const mb = (bytes: number, lang?: string) =>
  new Intl.NumberFormat(lang, { maximumFractionDigits: 0 }).format(Math.max(1, Math.round(bytes / (1024 * 1024))));

// bigLinksText / bigLinksHtml render the block of download links for files sent through Files.
export function bigLinksText(header: string, links: BigLink[], lang?: string): string {
  if (!links.length) return "";
  return `\n\n${header}\n${links.map((b) => `${b.name} (${mb(b.size, lang)} MB): ${b.url}`).join("\n")}\n`;
}

export function bigLinksHtml(header: string, links: BigLink[], lang?: string): string {
  if (!links.length) return "";
  const items = links.map((b) => `<li><a href="${escapeHtml(b.url)}">${escapeHtml(b.name)}</a> (${mb(b.size, lang)} MB)</li>`).join("");
  return `<br><br><b>${escapeHtml(header)}</b><ul>${items}</ul>`;
}
