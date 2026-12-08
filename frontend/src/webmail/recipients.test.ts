import { describe, it, expect } from "vitest";
import { isIncomplete, isValidAddress, parseRecipients, pickOnEnter, splitRecipients } from "./recipients";

describe("splitRecipients", () => {
  it("splits on comma, semicolon and newlines", () => {
    expect(splitRecipients("a@x.com, b@y.com;c@z.com\nd@w.com\r\ne@v.com")).toEqual(
      ["a@x.com", "b@y.com", "c@z.com", "d@w.com", "e@v.com"]);
  });
  it("keeps a comma inside a quoted display name", () => {
    expect(splitRecipients('"Silva, Ana" <ana@x.com>, b@y.com')).toEqual(['"Silva, Ana" <ana@x.com>', "b@y.com"]);
  });
  it("keeps a separator inside angle brackets and honours escaped quotes", () => {
    expect(splitRecipients('"A \\" , B" <a@x.com>; <b@y.com>')).toEqual(['"A \\" , B" <a@x.com>', "<b@y.com>"]);
  });
  it("drops empty tokens", () => {
    expect(splitRecipients(" , ;; \n ")).toEqual([]);
  });
});

describe("parseRecipients", () => {
  it("parses a plain list", () => {
    expect(parseRecipients("a@x.com, b@y.com")).toEqual([
      { email: "a@x.com", valid: true }, { email: "b@y.com", valid: true }]);
  });
  it("extracts the address and keeps the name", () => {
    expect(parseRecipients("Ana <ana@x.com>; b@y.com")).toEqual([
      { email: "ana@x.com", name: "Ana", valid: true }, { email: "b@y.com", valid: true }]);
  });
  it("unquotes display names with commas and escapes", () => {
    expect(parseRecipients('"Silva, Ana" <ana@x.com>')).toEqual([{ email: "ana@x.com", name: "Silva, Ana", valid: true }]);
    expect(parseRecipients('"Ana \\"A\\" Silva" <ana@x.com>')[0].name).toBe('Ana "A" Silva');
  });
  it("accepts a bare angle address", () => {
    expect(parseRecipients("<ana@x.com>")).toEqual([{ email: "ana@x.com", valid: true }]);
  });
  it("de-duplicates case-insensitively and keeps a name from a later duplicate", () => {
    expect(parseRecipients("Ana@X.com, ana@x.com, Ana <ANA@x.com>")).toEqual([
      { email: "Ana@X.com", name: "Ana", valid: true }]);
  });
  it("marks invalid entries instead of dropping them", () => {
    const r = parseRecipients("not-an-address, a@x.com, Ana Silva, a@@x.com, a@x");
    expect(r.map((x) => [x.email, x.valid])).toEqual([
      ["not-an-address", false], ["a@x.com", true], ["Ana Silva", false], ["a@@x.com", false], ["a@x", true]]);
  });
  it("trims whitespace and handles multi-line pastes", () => {
    expect(parseRecipients("  a@x.com  \n\n  b@y.com  ").map((x) => x.email)).toEqual(["a@x.com", "b@y.com"]);
  });
  it("returns nothing for blank input", () => {
    expect(parseRecipients("   ")).toEqual([]);
  });
});

describe("isValidAddress", () => {
  it("accepts ordinary and plus/subdomain addresses", () => {
    for (const a of ["a@x.com", "a.b+tag@mail.example.co.uk", "a_b-c@x.io"]) expect(isValidAddress(a)).toBe(true);
  });
  it("rejects malformed ones", () => {
    for (const a of ["", "a", "@x.com", "a@", "a b@x.com", "a@x..com", "a@.com", "a@x.com.", "a@x.com,b@y.com", "Ana <a@x.com>"]) {
      expect(isValidAddress(a)).toBe(false);
    }
  });
});

describe("isIncomplete", () => {
  it("is true inside an open quote or angle bracket", () => {
    expect(isIncomplete('"Silva')).toBe(true);
    expect(isIncomplete("Ana <ana@x")).toBe(true);
  });
  it("is false for complete text", () => {
    expect(isIncomplete('"Silva, Ana" <ana@x.com>')).toBe(false);
    expect(isIncomplete("a@x.com")).toBe(false);
  });
});

describe("pickOnEnter", () => {
  it("takes the suggestion for a partial name", () => {
    expect(pickOnEnter("ana", false)).toBe(true);
    expect(pickOnEnter("ana@", false)).toBe(true);
  });
  it("keeps a complete address typed by hand", () => {
    expect(pickOnEnter("ana@x.com", false)).toBe(false);
    expect(pickOnEnter("Ana <ana@x.com>", false)).toBe(false);
  });
  it("always takes the suggestion after the arrows were used", () => {
    expect(pickOnEnter("ana@x.com", true)).toBe(true);
  });
});
