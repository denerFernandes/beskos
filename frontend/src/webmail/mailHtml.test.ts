import { describe, it, expect } from "vitest";
import { cleanStyle, neutralize, mailCsp, splitLinks } from "./mailHtml";

// Vitest runs in node here (no jsdom/happy-dom installed), so DOMPurify itself cannot run. The
// hook logic is pure over a tiny element stand-in, which is what these tests drive.
function fakeEl(tag: string, attrs: Record<string, string>): Element {
  const a = { ...attrs };
  return {
    tagName: tag,
    getAttribute: (n: string) => (n in a ? a[n] : null),
    setAttribute: (n: string, v: string) => { a[n] = v; },
    removeAttribute: (n: string) => { delete a[n]; },
    attrs: a,
  } as unknown as Element;
}
const attrsOf = (e: Element) => (e as unknown as { attrs: Record<string, string> }).attrs;

describe("cleanStyle drops remote loading", () => {
  const hostile = [
    "background:url(https://tracker.example/p.gif)",
    "background-image: url('https://tracker.example/p.gif')",
    "background-image:image-set('https://tracker.example/p.gif' 1x)",
    "background-image:-webkit-image-set(url(//t.example/p.gif) 1x)",
    "background:u\\72l(https://tracker.example/p.gif)",
    "background:u/**/rl(https://tracker.example/p.gif)",
    "background:URL( https://tracker.example/p.gif )",
    "@import 'https://tracker.example/x.css'",
    "width:expression(alert(1))",
    "list-style-image:url(https://tracker.example/p.gif)",
    "content:url(https://tracker.example/p.gif)",
  ];
  it.each(hostile)("removes %s", (d) => {
    const out = cleanStyle(`color:red; ${d}; font-size:14px`);
    expect(out).not.toMatch(/tracker|import|expression|image-set|url/i);
    expect(out).toBe("color:red; font-size:14px");
  });
  it("removes position fixed and sticky, keeps relative", () => {
    expect(cleanStyle("position:fixed;top:0;left:0")).toBe("top:0; left:0");
    expect(cleanStyle("POSITION : sticky")).toBe("");
    expect(cleanStyle("position:relative")).toBe("position:relative");
  });
  it("is not fooled by a semicolon inside a url()", () => {
    expect(cleanStyle("background:url(data:image/png;base64,AAAA);color:blue")).toBe("color:blue");
  });
  it("keeps ordinary formatting", () => {
    const css = "color:#333; font-family:Arial, 'Helvetica Neue', sans-serif; width:600px; background-color:#f4f4f4; border:1px solid #ccc; padding:8px 12px";
    expect(cleanStyle(css)).toBe(css.replace(/; /g, "; "));
  });
});

describe("neutralize", () => {
  it("blocks remote img src and keeps cid and data", () => {
    const remote = fakeEl("IMG", { src: "https://t.example/p.gif" });
    neutralize(remote);
    expect(attrsOf(remote).src).toBeUndefined();
    expect(attrsOf(remote)["data-blocked-src"]).toBe("https://t.example/p.gif");
    const cid = fakeEl("IMG", { src: "cid:logo@x" });
    neutralize(cid);
    expect(attrsOf(cid).src).toBe("cid:logo@x");
    const data = fakeEl("IMG", { src: "data:image/png;base64,AAAA" });
    neutralize(data);
    expect(attrsOf(data).src).toBeDefined();
    const proto = fakeEl("IMG", { src: "//t.example/p.gif" });
    neutralize(proto);
    expect(attrsOf(proto).src).toBeUndefined();
  });
  it("removes background, poster, srcset and SVG href", () => {
    const td = fakeEl("TD", { background: "https://t.example/p.gif", style: "background:url(https://t.example/p.gif);color:red" });
    neutralize(td);
    expect(attrsOf(td).background).toBeUndefined();
    expect(attrsOf(td).style).toBe("color:red");
    const img = fakeEl("IMG", { src: "cid:a", srcset: "https://t.example/p.gif 2x" });
    neutralize(img);
    expect(attrsOf(img).srcset).toBeUndefined();
    const video = fakeEl("VIDEO", { src: "https://t.example/v.mp4", poster: "https://t.example/p.gif" });
    neutralize(video);
    expect(Object.keys(attrsOf(video))).toEqual([]);
    const use = fakeEl("USE", { href: "https://t.example/s.svg#a", "xlink:href": "https://t.example/s.svg#a" });
    neutralize(use);
    expect(Object.keys(attrsOf(use))).toEqual([]);
  });
  it("drops an emptied style attribute and hardens links", () => {
    const div = fakeEl("DIV", { style: "position:fixed" });
    neutralize(div);
    expect(attrsOf(div).style).toBeUndefined();
    const a = fakeEl("A", { href: "https://x.example" });
    neutralize(a);
    expect(attrsOf(a).rel).toContain("noopener");
  });
});

describe("mailCsp", () => {
  it("forbids scripts and remote images until allowed", () => {
    const blocked = mailCsp(false);
    expect(blocked).toContain("default-src 'none'");
    expect(blocked).not.toContain("https:");
    expect(blocked).not.toContain("script-src");
    expect(mailCsp(true)).toContain("img-src data: blob: https:");
  });
});

describe("splitLinks", () => {
  it("cuts web addresses out of plain text, leaving trailing punctuation as text", () => {
    expect(splitLinks("See https://example.com/a?b=1. Thanks")).toEqual([
      { text: "See " }, { text: "https://example.com/a?b=1", url: "https://example.com/a?b=1" }, { text: ". Thanks" },
    ]);
    expect(splitLinks("(http://x.org)")).toEqual([{ text: "(" }, { text: "http://x.org", url: "http://x.org" }, { text: ")" }]);
  });
  it("leaves text without addresses and non-web schemes alone", () => {
    expect(splitLinks("no links here")).toEqual([{ text: "no links here" }]);
    expect(splitLinks("javascript:alert(1)")).toEqual([{ text: "javascript:alert(1)" }]);
  });
});
