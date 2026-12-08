import { describe, it, expect } from "vitest";
import { replySubject, forwardSubject } from "./mailSubject";

describe("replySubject", () => {
  it("adds Re: to a plain subject", () => {
    expect(replySubject("Invoice")).toBe("Re: Invoice");
    expect(replySubject("")).toBe("Re: ");
    expect(replySubject(undefined)).toBe("Re: ");
  });

  it.each(["Re: x", "RE: x", "re:x", "AW: x", "Aw: x", "RES: x", "SV: x", "R: x", "Re[2]: x", "  Re : x"])(
    "does not stack a second prefix on %j", (s) => {
      expect(replySubject(s)).toBe(s);
    });

  it("prefixes a forwarded subject and words that only start like a prefix", () => {
    expect(replySubject("Fwd: x")).toBe("Re: Fwd: x");
    expect(replySubject("Report: Q3")).toBe("Re: Report: Q3");
    expect(replySubject("Resumo: x")).toBe("Re: Resumo: x");
  });
});

describe("forwardSubject", () => {
  it("adds Fwd: to a plain subject or a reply", () => {
    expect(forwardSubject("Invoice")).toBe("Fwd: Invoice");
    expect(forwardSubject("Re: Invoice")).toBe("Fwd: Re: Invoice");
  });

  it.each(["FW: x", "Fw: x", "Fwd: x", "FWD: x", "WG: x", "ENC: x", "TR: x", "RV: x", "Fwd[3]: x"])(
    "does not stack a second prefix on %j", (s) => {
      expect(forwardSubject(s)).toBe(s);
    });

  it("is not fooled by words that start with a prefix", () => {
    expect(forwardSubject("Travel: plan")).toBe("Fwd: Travel: plan");
  });
});
