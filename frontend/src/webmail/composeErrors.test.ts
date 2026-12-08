import { describe, it, expect, vi } from "vitest";
import { composeErrorKey, composeErrorText, jmapType } from "./composeErrors";
import { IdentityError } from "../jmap/identity";

describe("jmapType", () => {
  it("reads the type of a notCreated entry", () => {
    expect(jmapType('draft failed: {"draft":{"type":"tooLarge","description":"x"}}')).toBe("tooLarge");
  });
  it("reads a method-level error", () => {
    expect(jmapType('JMAP method: {"type":"serverFail"}')).toBe("serverFail");
  });
  it("falls back to a regex on truncated JSON", () => {
    expect(jmapType('draft failed: {"draft":{"type":"overQuota",')).toBe("overQuota");
  });
  it("returns undefined without JSON", () => { expect(jmapType("boom")).toBeUndefined(); });
});

describe("composeErrorKey", () => {
  it("maps known JMAP types", () => {
    for (const [type, name] of [["invalidProperties", "invalidProperties"], ["tooLarge", "tooLarge"], ["overQuota", "overQuota"], ["forbiddenFrom", "forbiddenFrom"]]) {
      expect(composeErrorKey(new Error(`draft failed: {"draft":{"type":"${type}"}}`)).key).toBe(`webmail.compose.err.${name}`);
    }
  });
  it("maps send failures too", () => {
    expect(composeErrorKey(new Error('send failed: {"s":{"type":"forbiddenFrom"}}')).key).toBe("webmail.compose.err.forbiddenFrom");
  });
  it("falls back to the generic sentence for unknown types and shapes", () => {
    expect(composeErrorKey(new Error('draft failed: {"draft":{"type":"somethingNew"}}')).key).toBe("webmail.compose.err.generic");
    expect(composeErrorKey("x").key).toBe("webmail.compose.err.generic");
    expect(composeErrorKey(undefined).key).toBe("webmail.compose.err.generic");
  });
  it("maps HTTP status carried in the JMAP client message", () => {
    expect(composeErrorKey(new Error("JMAP: HTTP 429")).key).toBe("webmail.compose.err.rateLimited");
    expect(composeErrorKey(new Error("JMAP: HTTP 503")).key).toBe("webmail.compose.err.unavailable");
    expect(composeErrorKey(new Error("JMAP: HTTP 413")).key).toBe("webmail.compose.err.tooLarge");
    expect(composeErrorKey(new Error("JMAP: HTTP 400")).key).toBe("webmail.compose.err.generic");
  });
  it("prefers an error_code over everything else", () => {
    const e = Object.assign(new Error("translated"), { status: 429, code: "mail.daily_limit_reached" });
    expect(composeErrorKey(e).key).toBe("server.mail.daily_limit_reached");
  });
  it("uses a numeric status property when there is no code", () => {
    expect(composeErrorKey(Object.assign(new Error("x"), { status: 429 })).key).toBe("webmail.compose.err.rateLimited");
  });
  it("maps a missing identity", () => {
    expect(composeErrorKey(new Error("no sending identity available")).key).toBe("webmail.compose.err.noIdentity");
  });
  it("maps IdentityError with the address", () => {
    expect(composeErrorKey(new IdentityError("a@x.com", "forbidden"))).toEqual({ key: "webmail.compose.fromRejected", params: { email: "a@x.com" } });
  });
  it("maps a network failure", () => {
    expect(composeErrorKey(new TypeError("Failed to fetch")).key).toBe("webmail.compose.err.network");
  });
});

describe("composeErrorText", () => {
  it("translates, never echoes the raw text, and logs the detail", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const t = (k: string) => `T(${k})`;
    const out = composeErrorText(t, new Error('draft failed: {"draft":{"type":"tooLarge"}}'));
    expect(out).toBe("T(webmail.compose.err.tooLarge)");
    expect(out).not.toContain("draft failed");
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
