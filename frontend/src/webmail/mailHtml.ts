import DOMPurify from "dompurify";

// Sanitization of email HTML. This is NOT done by hand: the body comes from a hostile sender by
// definition, and a homemade filter always lets a vector through (svg onload, javascript: in href,
// css expression, …). DOMPurify is the responsible choice — this is a security dependency,
// not a convenience one (law §2.5).

export interface SanitizedMail {
  html: string;
  blockedImages: number; // how many external images were removed (to offer "show")
}

// CSS can load remote resources and overlay the page without any script: url(), image-set(),
// @import, and position:fixed. DOMPurify does not look inside style values, so we do it here.
// Anything that can fetch a resource is dropped for good — "show images" restores <img> only.
const CSS_FETCH = /(?:url|src|image|image-set|cross-fade|element|paint)\s*\(|@import|expression\s*\(|javascript:|behavior\s*:|-moz-binding/i;
const CSS_OVERLAY = /^\s*position\s*:\s*(?:fixed|sticky)\b/i;

// Splits a declaration list on top-level ";" (not inside quotes or parentheses).
function splitDeclarations(css: string): string[] {
  const out: string[] = [];
  let depth = 0, quote = "", cur = "";
  for (const ch of css) {
    if (quote) { if (ch === quote) quote = ""; }
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
    else if (ch === ";" && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}

// cleanStyle removes the declarations that load remote content or escape the message's box.
// Comments and CSS escapes are resolved first, so "u\72l(" and "u/**/rl(" cannot hide a url().
export function cleanStyle(style: string): string {
  const kept = splitDeclarations(style).filter((decl) => {
    const flat = decl
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\\([0-9a-f]{1,6})\s?/gi, (_m, hex: string) => String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff) || 0xfffd))
      .replace(/\\(.)/g, "$1");
    return flat.trim() !== "" && !CSS_FETCH.test(flat) && !CSS_OVERLAY.test(flat);
  });
  return kept.map((d) => d.trim()).join("; ");
}

// Attributes that load a remote resource and that nothing in an email needs. Most are already
// outside ALLOWED_ATTR; removing them here keeps the guarantee if the allow-list ever grows.
const REMOTE_ATTRS = ["background", "poster", "srcset", "lowsrc", "dynsrc", "ping", "xlink:href"];
const REMOTE_TAGS = new Set(["SOURCE", "LINK", "VIDEO", "AUDIO", "TRACK", "EMBED", "OBJECT", "IFRAME", "IMAGE", "USE", "FEIMAGE"]);

// neutralize is the body of the DOMPurify hook; exported so it can be tested without a DOM.
export function neutralize(node: Element): void {
  const tag = node.tagName.toUpperCase();
  // Every link opens in a new tab without passing the referer/opener — an email doesn't control our tab.
  if (tag === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer nofollow");
  }
  for (const a of REMOTE_ATTRS) node.removeAttribute(a);
  if (REMOTE_TAGS.has(tag)) { node.removeAttribute("src"); node.removeAttribute("href"); }
  const style = node.getAttribute("style");
  if (style !== null) {
    const cleaned = cleanStyle(style);
    if (cleaned) node.setAttribute("style", cleaned); else node.removeAttribute("style");
  }
  // External images are trackers until proven otherwise (the "pixel" that confirms the open).
  // We keep the original src in data-src and remove the real one; the UI decides whether to load them.
  if (tag === "IMG") {
    const src = (node.getAttribute("src") ?? "").trim();
    if (/^https?:/i.test(src)) {
      node.setAttribute("data-blocked-src", src);
      node.removeAttribute("src");
    } else if (!/^(?:cid|data):/i.test(src)) {
      node.removeAttribute("src"); // odd schemes: out
    }
  }
}

// Content-Security-Policy for the iframe that shows the message (defense in depth behind the
// sanitizer): no script, no fonts/media/frames, and images only from data:/blob: (inline cid
// images) plus http(s) once the person chose to show them. This also covers CSS images.
export function mailCsp(allowRemoteImages: boolean): string {
  const img = allowRemoteImages ? "img-src data: blob: https: http:" : "img-src data: blob:";
  return `default-src 'none'; ${img}; style-src 'unsafe-inline'; form-action 'none'`;
}

let hookInstalled = false;
function installHook() {
  if (hookInstalled) return;
  hookInstalled = true;
  DOMPurify.addHook("afterSanitizeAttributes", neutralize);
}

const CONFIG = {
  // Allow-list: only what makes sense in an email. No <script>, <iframe>, <object>, <form>, <style>
  // with global selectors, etc. FORBID_TAGS is redundant with the allow-list, but makes the intent clear.
  ALLOWED_TAGS: [
    "a", "b", "strong", "i", "em", "u", "s", "strike", "sub", "sup", "br", "hr", "p", "div", "span",
    "blockquote", "pre", "code", "ul", "ol", "li", "dl", "dt", "dd",
    "table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption", "colgroup", "col",
    "h1", "h2", "h3", "h4", "h5", "h6", "img", "figure", "figcaption", "font", "center", "small",
  ],
  ALLOWED_ATTR: [
    "href", "title", "alt", "src", "width", "height", "align", "valign", "border", "cellpadding",
    "cellspacing", "colspan", "rowspan", "bgcolor", "color", "face", "size", "dir", "style", "target", "rel",
  ],
  FORBID_TAGS: ["script", "iframe", "object", "embed", "form", "input", "button", "style", "link", "meta", "base"],
  FORBID_ATTR: ["srcset", "onerror", "onload", "onclick", "formaction"],
  ALLOW_DATA_ATTR: false,
  ADD_ATTR: ["target", "data-blocked-src"],
  // No javascript:/vbscript:/data:text-html in href — DOMPurify already blocks it, but being explicit is better.
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|cid):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
};

// sanitize returns the safe HTML and how many external images were blocked.
export function sanitize(html: string): SanitizedMail {
  installHook();
  const clean = DOMPurify.sanitize(html, CONFIG as Parameters<typeof DOMPurify.sanitize>[1]) as unknown as string;
  const blockedImages = (clean.match(/data-blocked-src=/g) ?? []).length;
  return { html: clean, blockedImages };
}

// sanitizeRich cleans up internal collaborative-content HTML before injecting it via innerHTML
// (chat canvas, signatures). The author is a colleague, not an anonymous sender, so we keep
// formatting and inline images/links — but we NEVER trust third-party HTML: DOMPurify removes
// <script>, hostile SVG, and event handlers (onerror/onload/…), which is the real stored-XSS
// vector here.
export function sanitizeRich(html: string): string {
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: ["script", "iframe", "object", "embed", "form", "input", "button", "style", "link", "meta", "base"],
    FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover", "onfocus", "formaction", "srcset"],
    ADD_ATTR: ["target"],
  }) as unknown as string;
}

// unblockImages returns the same HTML with the external images restored — called only when the
// person clicks "show images", a conscious decision to accept the tracking on that email.
export function unblockImages(html: string): string {
  return html.replace(/data-blocked-src="([^"]*)"/g, (_m, src) => `src="${src}"`);
}

// Web addresses in a plain-text body, up to the first space, quote or angle bracket.
const URL_RE = /\bhttps?:\/\/[^\s<>"]+/gi;

// splitLinks cuts a plain-text body into text and web-address pieces, so the reader can render the
// addresses as links. Trailing punctuation (a full stop, a closing parenthesis) stays text.
export function splitLinks(text: string): { text: string; url?: string }[] {
  const out: { text: string; url?: string }[] = [];
  let last = 0;
  for (const match of text.matchAll(URL_RE)) {
    const url = match[0].replace(/[.,;:!?)\]}'"]+$/, "");
    const at = match.index ?? 0;
    if (!/^https?:\/\/[^/]/i.test(url)) continue;
    if (at > last) out.push({ text: text.slice(last, at) });
    out.push({ text: url, url });
    last = at + url.length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}
