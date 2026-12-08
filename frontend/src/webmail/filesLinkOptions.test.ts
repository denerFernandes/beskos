import { describe, it, expect } from "vitest";
import { linkOptions } from "./filesApi";

// The public-link request built by ShareModal: editing an existing link must not send the
// password or expiry the owner did not touch, or the server would replace them.
const base = { exists: true, expDays: null, defaultDays: 30, pw: "", pwClear: false, permission: "view" as const, allowDownload: false };

describe("linkOptions", () => {
  it("omits password and expiry when only the download toggle changed", () => {
    expect(linkOptions(base)).toEqual({ permission: "view", allow_download: false });
  });
  it("sends an empty password to remove it", () => {
    expect(linkOptions({ ...base, pwClear: true }).password).toBe("");
  });
  it("sends a typed password and a changed expiry", () => {
    const o = linkOptions({ ...base, pw: "s3cret", expDays: 7 });
    expect(o.password).toBe("s3cret");
    expect(o.expires_days).toBe(7);
  });
  it("gives a new link the default expiry", () => {
    expect(linkOptions({ ...base, exists: false }).expires_days).toBe(30);
  });
});
