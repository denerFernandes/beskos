import { describe, it, expect } from "vitest";
import { bigLinksHtml, bigLinksText, cidValue, dataUrlToBlob, escapeHtml, referencedCids, safeLinkUrl, textToHtml, toSendHtml } from "./composeHtml";

describe("toSendHtml", () => {
  it("turns an image shown from a local URL back into its cid", () => {
    const html = '<p>x</p><img src="blob:http://app/1234" data-cid="img-1@beskos" style="max-width:100%">';
    const out = toSendHtml(html);
    expect(out).toContain('src="cid:img-1@beskos"');
    expect(out).not.toContain("blob:");
    expect(out).not.toContain("data-cid");
  });

  it("keeps a data: src out when the image was embedded as a cid", () => {
    const out = toSendHtml('<img data-cid="a@b" src="data:image/png;base64,AAAA">');
    expect(out).toBe('<img src="cid:a@b">');
  });

  it("restores external images the reader blocked", () => {
    const out = toSendHtml('<img alt="logo" data-blocked-src="https://news.example/logo.png">');
    expect(out).toBe('<img src="https://news.example/logo.png" alt="logo">');
  });

  it("leaves other images and markup alone", () => {
    const html = '<b>hi</b><img src="cid:x@y"><img src="https://a/b.png">';
    expect(toSendHtml(html)).toBe(html);
  });
});

describe("referencedCids", () => {
  it("lists the cids the HTML points at", () => {
    const cids = referencedCids('<img src="cid:a@b"><img src="https://x"><IMG SRC="cid:c%40d">');
    expect([...cids]).toEqual(["a@b", "c@d"]);
    expect(referencedCids('<img src="cid:c%40d">').has("c@d")).toBe(true);
  });
  it("cidValue tolerates bad escapes", () => {
    expect(cidValue("cid:100%zz")).toBe("100%zz");
  });
});

describe("safeLinkUrl", () => {
  it("keeps web and mail addresses", () => {
    expect(safeLinkUrl("https://beskos.com/a?b=1")).toBe("https://beskos.com/a?b=1");
    expect(safeLinkUrl("mailto:ana@x.com")).toBe("mailto:ana@x.com");
  });
  it("completes bare hosts and addresses", () => {
    expect(safeLinkUrl("beskos.com")).toBe("https://beskos.com");
    expect(safeLinkUrl("localhost:3000/x")).toBe("https://localhost:3000/x");
    expect(safeLinkUrl("ana@x.com")).toBe("mailto:ana@x.com");
  });
  it("refuses script and data schemes", () => {
    expect(safeLinkUrl("javascript:alert(1)")).toBeNull();
    expect(safeLinkUrl(" JaVaScRiPt:alert(1)")).toBeNull();
    expect(safeLinkUrl("data:text/html,<b>")).toBeNull();
    expect(safeLinkUrl("   ")).toBeNull();
  });
});

describe("text helpers", () => {
  it("escapes and keeps line breaks", () => {
    expect(escapeHtml('<a href="x">&')).toBe("&lt;a href=&quot;x&quot;&gt;&amp;");
    expect(textToHtml("a<b\nc")).toBe("a&lt;b<br>c");
  });
  it("renders the Files link block", () => {
    const links = [{ name: "big<1>.zip", size: 50 * 1024 * 1024, url: "https://h/d?t=1&u=2" }];
    expect(bigLinksText("Files:", links, "en")).toBe("\n\nFiles:\nbig<1>.zip (50 MB): https://h/d?t=1&u=2\n");
    const html = bigLinksHtml("Files:", links, "en");
    expect(html).toContain('href="https://h/d?t=1&amp;u=2"');
    expect(html).toContain("big&lt;1&gt;.zip");
    expect(bigLinksText("Files:", [], "en")).toBe("");
  });
});

describe("dataUrlToBlob", () => {
  it("decodes base64 images", async () => {
    const b = dataUrlToBlob("data:image/png;base64,aGVsbG8=");
    expect(b?.type).toBe("image/png");
    expect(await b?.text()).toBe("hello");
  });
  it("decodes percent-encoded data and rejects other URLs", async () => {
    expect(await dataUrlToBlob("data:text/plain,a%20b")?.text()).toBe("a b");
    expect(dataUrlToBlob("https://x/y.png")).toBeNull();
    expect(dataUrlToBlob("data:image/png;base64,@@@")).toBeNull();
  });
});
