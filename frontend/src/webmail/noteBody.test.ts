import { describe, expect, it } from "vitest";

import { isPlainBody, paragraphs, plainText } from "./noteBody";

describe("isPlainBody", () => {
  it("accepts what the panel writes", () => {
    expect(isPlainBody(paragraphs("one\n\ntwo"))).toBe(true);
    expect(isPlainBody([])).toBe(true);
    expect(isPlainBody(null)).toBe(true);
    expect(isPlainBody([{ type: "paragraph" }])).toBe(true);
  });

  it("rejects formatting the textarea would drop", () => {
    expect(isPlainBody([{ type: "heading", content: [] }])).toBe(false);
    expect(isPlainBody([{ type: "checkListItem", content: [] }])).toBe(false);
    expect(isPlainBody([{ type: "paragraph", content: [{ type: "text", text: "x", styles: { bold: true } }] }])).toBe(false);
    expect(isPlainBody([{ type: "paragraph", content: [{ type: "mention", props: {} }] }])).toBe(false);
    expect(isPlainBody([{ type: "paragraph", content: [], children: [{ type: "paragraph" }] }])).toBe(false);
    expect(isPlainBody("legacy string")).toBe(false);
  });
});

describe("paragraphs", () => {
  it("writes one block per line", () => {
    expect(paragraphs("a\nb")).toHaveLength(2);
    expect(paragraphs("")).toEqual([{ type: "paragraph", content: [] }]);
  });
});

describe("plainText", () => {
  it("reverses paragraphs", () => {
    expect(plainText(paragraphs("one\n\ntwo"))).toBe("one\n\ntwo");
    expect(plainText(null)).toBe("");
  });
});
