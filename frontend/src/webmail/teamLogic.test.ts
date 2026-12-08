import { describe, it, expect } from "vitest";
import { normalizeLogin, loginOk, firstActiveDomain } from "./teamLogic";

describe("onboardingTeam", () => {
  it("normalizes the login to a lowercase local part", () => {
    expect(normalizeLogin("  Ana@Acme.com ")).toBe("ana");
    expect(normalizeLogin("joao")).toBe("joao");
  });
  it("accepts only non-empty logins without spaces", () => {
    expect(loginOk("")).toBe(false);
    expect(loginOk("a b")).toBe(false);
    expect(loginOk("ana")).toBe(true);
  });
  it("picks the first active domain", () => {
    expect(firstActiveDomain(undefined)).toBeUndefined();
    expect(firstActiveDomain([{ provision_state: "pending" }])).toBeUndefined();
    expect(firstActiveDomain([{ provision_state: "pending" }, { provision_state: "active" }])).toEqual({ provision_state: "active" });
  });
});
